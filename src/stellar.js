// Stellar testnet plumbing: Horizon reads, Friendbot funding, building and
// submitting a payment, and — most importantly — verifying one on-chain.
//
// Testnet only. The network passphrase and Horizon URL are constants, not
// options, so this code cannot be pointed at mainnet by a stray env var.

import {
  Account, Keypair, TransactionBuilder, Networks, Operation, Asset, Memo,
} from '@stellar/stellar-sdk';
import { toStroops, fromStroops } from './money.js';

export const HORIZON_URL = 'https://horizon-testnet.stellar.org';
export const FRIENDBOT_URL = 'https://friendbot.stellar.org';
export const NETWORK_PASSPHRASE = Networks.TESTNET;
export const explorerTx = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const explorerAccount = (id) => `https://stellar.expert/explorer/testnet/account/${id}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Hex tx hash. SDK v17's tx.hash() returns a Uint8Array, whose
 *  toString('hex') silently ignores the argument and yields comma-joined
 *  bytes — a bug we hit live, hence this helper and its test. */
export function txHashHex(tx) {
  return Buffer.from(tx.hash()).toString('hex');
}

/** GET a Horizon path with retries on transient failures. Throws with
 *  `.status` set on a definitive HTTP error (e.g. 404). */
export async function horizonGet(path, { fetchImpl = fetch, retries = 3 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(`${HORIZON_URL}${path}`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) return res.json();
      const err = new Error(`Horizon ${res.status} for ${path}`);
      err.status = res.status;
      if (res.status < 500 && res.status !== 429) throw err; // definitive
      lastErr = err;
    } catch (e) {
      if (e.status && e.status < 500 && e.status !== 429) throw e;
      lastErr = e;
    }
    if (attempt < retries) await sleep(800 * (attempt + 1));
  }
  throw lastErr;
}

export async function accountExists(publicKey, opts) {
  try { await horizonGet(`/accounts/${publicKey}`, opts); return true; }
  catch (e) { if (e.status === 404) return false; throw e; }
}

/** Fund a testnet account via Friendbot if it does not exist yet. */
export async function ensureFunded(publicKey, { log = () => {} } = {}) {
  if (await accountExists(publicKey)) return 'already-funded';
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`, {
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) break;
      const body = await res.text();
      if (/already|createAccountAlreadyExist/i.test(body)) break;
      throw new Error(`Friendbot ${res.status}: ${body.slice(0, 200)}`);
    } catch (e) {
      if (attempt === 4) throw e;
      log(`  Friendbot attempt ${attempt} failed (${e.message.slice(0, 80)}), retrying…`);
      await sleep(2000 * attempt);
    }
  }
  // Friendbot returns before Horizon always indexes the account — wait for it.
  for (let i = 0; i < 20; i++) {
    if (await accountExists(publicKey)) return 'funded';
    await sleep(1500);
  }
  throw new Error(`account ${publicKey} still not visible on Horizon after Friendbot`);
}

export async function xlmBalance(publicKey) {
  const acct = await horizonGet(`/accounts/${publicKey}`);
  return acct.balances.find((b) => b.asset_type === 'native')?.balance ?? '0';
}

/**
 * Pay `amountXlm` to `destination` with a text memo, on testnet.
 * Returns the transaction hash. The secret never leaves this function and
 * is never logged.
 *
 * Submission discipline — a payment is NEVER sent twice:
 * the envelope is built and signed exactly once, its hash is computed
 * locally before submitting, and the signed XDR is POSTed exactly once.
 * If that POST times out or Horizon answers 503/504, the outcome is
 * *unknown*, not failed — the transaction may already be in a ledger — so
 * we never re-sign, re-sequence, or re-pay. Instead we poll Horizon for
 * that one hash until past the transaction's own timebound, then check the
 * source account's sequence number: unchanged means the expired envelope
 * can never land (safe for a human to retry later); advanced-but-not-found
 * is reported as ambiguous with the hash, for a human to check. No code
 * path here, or in the client, automatically pays a second time.
 *
 * Plain fetch is used rather than the SDK's Horizon client: in testing the
 * SDK client hung for 60s on submit while Horizon itself answered curl and
 * fetch in under a second.
 */
export async function payXlm({ secret, destination, amountXlm, memo }) {
  const source = Keypair.fromSecret(secret);
  const before = await horizonGet(`/accounts/${source.publicKey()}`);
  const TIMEBOUND_S = 60;
  const builtAt = Date.now();
  const tx = new TransactionBuilder(new Account(source.publicKey(), before.sequence), {
    fee: '10000', // 0.001 XLM — comfortably above testnet base fee, avoids surge stalls
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(Operation.payment({
      destination,
      asset: Asset.native(),
      amount: String(amountXlm),
    }))
    .addMemo(Memo.text(memo))
    .setTimeout(TIMEBOUND_S)
    .build();
  tx.sign(source);
  const hash = txHashHex(tx); // known before submission, so we can always look it up

  let submitNote = '';
  try {
    const res = await fetch(`${HORIZON_URL}/transactions`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ tx: tx.toXDR() }),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) return hash;
    const body = await res.json().catch(() => ({}));
    if (res.status === 400) {
      // Definitive: Horizon rejected it, or it landed and failed. Either
      // way this envelope will not move money, and we do not send another.
      const codes = body.extras?.result_codes;
      throw new Error(`payment rejected by Horizon (tx ${hash}): ${JSON.stringify(codes ?? body.title ?? body)}`);
    }
    submitNote = `Horizon answered ${res.status} on submit`;
  } catch (e) {
    if (/payment rejected/.test(e.message)) throw e;
    submitNote = `submit request did not complete (${e.name}: ${e.message})`;
  }

  // Outcome unknown. Poll for this exact hash until well past the timebound.
  const deadline = builtAt + (TIMEBOUND_S + 30) * 1000;
  while (Date.now() < deadline) {
    try {
      const found = await horizonGet(`/transactions/${hash}`, { retries: 0 });
      if (found.successful) return hash;
      throw new Error(`payment landed but failed on-chain (tx ${hash})`);
    } catch (e) {
      if (/landed but failed/.test(e.message)) throw e;
      await sleep(2000); // 404 = not (yet) in a ledger; keep watching the same hash
    }
  }

  const after = await horizonGet(`/accounts/${source.publicKey()}`);
  if (after.sequence === before.sequence) {
    throw new Error(
      `${submitNote}; tx ${hash} never appeared and its ${TIMEBOUND_S}s timebound has ` +
      'expired with the account sequence unchanged, so it can never land. ' +
      'No money moved — safe to run the demo again.');
  }
  throw new Error(
    `${submitNote}; tx ${hash} was not found but the account sequence advanced, ` +
    `so the outcome is ambiguous. Check ${explorerTx(hash)} before paying again — ` +
    'this code will not do it for you.');
}

/**
 * Verify, from Horizon data alone, that `txHash` is a successful native-XLM
 * payment of at least `minAmountXlm` to `destination` carrying exactly
 * `memo`. Returns { ok:true, payer, amountXlm, ledger } or
 * { ok:false, reason }. Trusts nothing the client claimed.
 */
export async function verifyPayment(txHash, { destination, minAmountXlm, memo }, opts = {}) {
  if (!/^[0-9a-f]{64}$/i.test(txHash ?? '')) return { ok: false, reason: 'malformed_tx_hash' };

  let tx;
  try {
    // A just-submitted tx can take a ledger or two to be queryable.
    for (let attempt = 0; ; attempt++) {
      try { tx = await horizonGet(`/transactions/${txHash}`, { ...opts, retries: 0 }); break; }
      catch (e) {
        if (e.status === 404 && attempt < 6) { await sleep(1500); continue; }
        throw e;
      }
    }
  } catch (e) {
    return { ok: false, reason: e.status === 404 ? 'tx_not_found' : `horizon_error:${e.message}` };
  }

  if (!tx.successful) return { ok: false, reason: 'tx_failed_on_chain' };
  if (tx.memo_type !== 'text' || tx.memo !== memo) return { ok: false, reason: 'memo_mismatch' };

  const ops = await horizonGet(`/transactions/${txHash}/operations?limit=50`, opts);
  const payment = (ops._embedded?.records ?? []).find(
    (op) => op.type === 'payment' && op.asset_type === 'native' && op.to === destination,
  );
  if (!payment) return { ok: false, reason: 'no_native_payment_to_destination' };
  if (toStroops(payment.amount) < toStroops(minAmountXlm)) {
    return { ok: false, reason: `underpaid:${payment.amount}<${minAmountXlm}` };
  }
  return { ok: true, payer: payment.from, amountXlm: fromStroops(toStroops(payment.amount)), ledger: tx.ledger };
}

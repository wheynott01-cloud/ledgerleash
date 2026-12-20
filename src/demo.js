// One-command demo:  npm install && npm run demo
//
// Creates and Friendbot-funds two testnet accounts (first run only), starts
// the tollgate, then lets a leashed agent loose on it:
//
//   1-3. three real paid API calls, each settled in testnet XLM
//     4. a replay of payment #1            → rejected by the server
//     5. a 5 XLM premium call               → refused by the per-call cap
//     6. a lookalike merchant               → refused by the allowlist
//     7. owner flips the kill switch       → refused, agent frozen
//     8. one more call than the budget has  → refused by the 24h budget
//
// Refusals happen before signing: no transaction exists for 5–8, and that
// is the point. The dashboard stays up afterwards (Ctrl-C to stop), unless
// DEMO_EXIT=1 is set (used by CI).

import { rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { loadOrCreateKeys } from './keys.js';
import { createTollgate } from './server.js';
import { LeashedAgent } from './client.js';
import { ensureFunded, xlmBalance, explorerTx, explorerAccount } from './stellar.js';
import { TESTNET_USDC_ISSUER } from './data.js';
import { short } from './policy.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STATE = process.env.LEDGERLEASH_STATE || join(ROOT, '.ledgerleash');
const line = (s = '') => console.log(s);
const step = (n, s) => line(`\n── ${n}. ${s}`);

function expect(cond, message) {
  if (!cond) throw new Error(`demo check failed: ${message}`);
}

async function main() {
  line('🐕 LedgerLeash — pay-per-call APIs for AI agents, with a spending leash');
  line('   Stellar TESTNET. No real money. Every tx hash below is verifiable.\n');

  const keys = loadOrCreateKeys(STATE);
  // Reproducible scenario: keep the funded keys, reset the demo's local
  // ledgers (nonces, events, spend). In production these persist — that is
  // what makes the budget and replay protection survive restarts.
  for (const f of ['nonces.json', 'events.jsonl', 'spend.json', 'leash.json', 'KILL', 'rogue']) {
    rmSync(join(STATE, f), { recursive: true, force: true });
  }

  line(`Merchant  ${keys.merchant.publicKey}`);
  line(`Agent     ${keys.agent.publicKey}`);
  for (const [name, kp] of [['merchant', keys.merchant], ['agent', keys.agent]]) {
    const how = await ensureFunded(kp.publicKey, { log: line });
    line(`  ${name}: ${how} · balance ${await xlmBalance(kp.publicKey)} XLM`);
  }

  const tollgate = createTollgate({ merchantPublicKey: keys.merchant.publicKey, stateDir: STATE });
  const port = await tollgate.listen(Number(process.env.PORT || 4020));
  const base = `http://localhost:${port}`;

  const agent = new LeashedAgent({
    keypair: keys.agent,
    stateDir: STATE,
    policy: {
      perCallCapXlm: '1',
      dailyBudgetXlm: '1',
      allowlist: [keys.merchant.publicKey], // exactly one approved merchant
      endpointPrefixes: ['/api/'],
    },
  });
  line(`\nTollgate up at ${base}   (dashboard: ${base}/)`);
  line('Leash: 1 XLM per call max · 1 XLM rolling 24h budget · 1 allowlisted merchant · kill switch armed');

  const paid = [];
  const showPaid = (r, summary) => {
    expect(r.ok, `expected a paid call, got ${JSON.stringify(r).slice(0, 300)}`);
    paid.push(r.payment);
    line(`   ✓ 402 → leash OK → paid ${r.payment.amountXlm} XLM → verified on Horizon → data served`);
    line(`   ${typeof summary === 'function' ? summary() : summary}`);
    line(`   tx ${r.payment.txHash}`);
    line(`      ${explorerTx(r.payment.txHash)}`);
    line(`   budget remaining: ${r.remainingXlm} XLM`);
  };
  const showRefusal = (r, reason) => {
    expect(r.refused && r.reason === reason, `expected refusal "${reason}", got ${JSON.stringify(r).slice(0, 300)}`);
    line(`   ⊘ REFUSED before signing (${r.reason})`);
    line(`     ${r.detail}`);
    line('     No transaction was built. The key was never touched.');
  };

  step(1, 'Agent buys live network stats — 0.1 XLM');
  const r1 = await agent.fetch(`${base}/api/network`);
  showPaid(r1, () => `latest testnet ledger #${r1.data.latestLedger}, closed ${r1.data.closedAt}, ` +
    `${r1.data.successfulTransactions} successful txs, base fee ${r1.data.baseFeeStroops} stroops`);

  step(2, 'Agent buys the XLM/USDC orderbook — 0.25 XLM');
  const r2 = await agent.fetch(`${base}/api/orderbook`);
  showPaid(r2, () => `SDEX XLM/USDC mid ${r2.data.mid} (bid ${r2.data.bestBid} / ask ${r2.data.bestAsk}, spread ${r2.data.spreadPct}%)`);

  step(3, 'Agent buys an account report on the testnet USDC issuer — 0.5 XLM');
  const r3 = await agent.fetch(`${base}/api/account/${TESTNET_USDC_ISSUER}`);
  showPaid(r3, () => `${short(TESTNET_USDC_ISSUER)} holds ${r3.data.xlmBalance} XLM, ${r3.data.signers} signer(s); ` +
    `risk notes: ${r3.data.riskNotes.join('; ')}`);

  step(4, 'Attacker replays payment #1 to get a second call for free');
  const replay = await fetch(`${base}/api/network`, {
    headers: { 'x-payment-tx': r1.payment.txHash, 'x-payment-nonce': r1.payment.nonce },
  });
  const replayBody = await replay.json();
  expect(replay.status === 409, `expected 409 replay_rejected, got ${replay.status}`);
  line(`   ↩ HTTP 409 ${replayBody.error} — the nonce is single-use and persisted to disk,`);
  line('     so even a server restart cannot resurrect a spent payment.');

  step(5, 'Agent tries the 5 XLM premium report (prompt injection, bug, or ambition)');
  showRefusal(await agent.fetch(`${base}/api/premium-report?address=${keys.merchant.publicKey}`), 'per_call_cap');

  step(6, 'A lookalike merchant offers the same API, payable to a different wallet');
  const rogue = createTollgate({
    merchantPublicKey: Keypair.random().publicKey(),
    stateDir: join(STATE, 'rogue'),
  });
  const roguePort = await rogue.listen(0);
  try {
    showRefusal(await agent.fetch(`http://localhost:${roguePort}/api/network`), 'merchant_not_allowlisted');
  } finally { await rogue.close(); }

  step(7, 'Owner flips the kill switch (touch .ledgerleash/KILL) mid-incident');
  writeFileSync(join(STATE, 'KILL'), 'frozen by owner\n');
  showRefusal(await agent.fetch(`${base}/api/network`), 'kill_switch');
  rmSync(join(STATE, 'KILL'), { force: true });
  line('     Owner removes the KILL file; the agent may spend again — within budget.');

  step(8, 'Agent tries one more orderbook call than its 24h allowance covers');
  showRefusal(await agent.fetch(`${base}/api/orderbook`), 'daily_budget');

  line('\n════════════════════════════════════════════════════════════════════');
  line('Result: 3 calls bought and verified on-chain · 1 replay rejected ·');
  line('        4 spends stopped by the leash before any key was used.');
  line(`Agent spent 0.85 of its 1 XLM allowance. It could not have spent more,`);
  line('no matter what the model, the prompt, or a malicious API told it to do.');
  line('\nVerify it yourself:');
  for (const p of paid) line(`  ${p.amountXlm} XLM  ${explorerTx(p.txHash)}`);
  line(`  agent     ${explorerAccount(keys.agent.publicKey)}`);
  line(`  merchant  ${explorerAccount(keys.merchant.publicKey)}`);
  line(`\nBalances now — agent ${await xlmBalance(keys.agent.publicKey)} XLM · merchant ${await xlmBalance(keys.merchant.publicKey)} XLM`);
  line(`\n📊 Dashboard: ${base}/`);

  if (process.env.DEMO_EXIT === '1') {
    await tollgate.close();
    line('(DEMO_EXIT=1 — shutting down)');
    return;
  }
  line('   Leaving it running. Ctrl-C to stop.');
}

main().catch((e) => {
  console.error(`\nDemo failed: ${e.message}`);
  console.error('If this is a Friendbot/Horizon hiccup, just run `npm run demo` again — keys and funding are reused.');
  process.exit(1);
});

// Full 402 flow against a mocked Horizon. The mock only "confirms" a
// payment the fake payImpl actually made, with the memo it was given — so
// these tests exercise the real server verification logic (memo, amount,
// destination, single-use, expiry), just without a network. The live
// version is `npm run demo`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { createTollgate } from '../src/server.js';
import { LeashedAgent } from '../src/client.js';

const merchant = Keypair.random();
const agentKp = Keypair.random();
const chain = { txs: new Map() }; // hash -> {memo, amount, to, from}
let payCalls = 0;
let stateDir, tollgate, base, agent;

const jsonRes = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });

async function mockHorizon(url) {
  const { pathname } = new URL(url);
  if (pathname === '/ledgers') return jsonRes({ _embedded: { records: [{
    sequence: 12345, closed_at: '2026-12-20T00:00:00Z', protocol_version: 22,
    successful_transaction_count: 10, failed_transaction_count: 1, operation_count: 12,
    total_coins: '50000000000.0', base_fee_in_stroops: 100 }] } });
  if (pathname === '/fee_stats') return jsonRes({
    fee_charged: { min: '100', mode: '100', p90: '200' }, ledger_capacity_usage: '0.1' });
  const ops = /^\/transactions\/([0-9a-f]{64})\/operations$/.exec(pathname);
  const tx = /^\/transactions\/([0-9a-f]{64})$/.exec(pathname);
  if (ops || tx) {
    const record = chain.txs.get((ops ?? tx)[1]);
    if (!record) return jsonRes({ title: 'Resource Missing' }, 404);
    if (tx) return jsonRes({ successful: true, memo_type: 'text', memo: record.memo, ledger: 12345 });
    return jsonRes({ _embedded: { records: [{
      type: 'payment', asset_type: 'native', to: record.to, from: record.from, amount: record.amount }] } });
  }
  if (pathname.startsWith('/accounts/')) return jsonRes({ balances: [], signers: [{}] });
  return jsonRes({}, 404);
}

before(async () => {
  stateDir = mkdtempSync(join(tmpdir(), 'ledgerleash-flow-'));
  tollgate = createTollgate({ merchantPublicKey: merchant.publicKey(), stateDir, fetchImpl: mockHorizon });
  base = `http://localhost:${await tollgate.listen(0)}`;
  agent = new LeashedAgent({
    keypair: { publicKey: agentKp.publicKey(), secret: agentKp.secret() },
    stateDir,
    policy: { perCallCapXlm: '1', dailyBudgetXlm: '1', allowlist: [merchant.publicKey()], endpointPrefixes: ['/api/'] },
    payImpl: async ({ destination, amountXlm, memo }) => {
      payCalls++;
      const hash = payCalls.toString(16).padStart(64, '0');
      chain.txs.set(hash, { memo, amount: amountXlm, to: destination, from: agentKp.publicKey() });
      return hash;
    },
  });
});
after(() => tollgate.close());

test('unpaid request gets machine-readable 402 terms', async () => {
  const res = await fetch(`${base}/api/network`);
  assert.equal(res.status, 402);
  const { payment } = await res.json();
  assert.equal(payment.amountXlm, '0.1');
  assert.equal(payment.destination, merchant.publicKey());
  assert.equal(payment.memo, `ll:${payment.nonce}`);
  assert.equal(payment.network, 'stellar-testnet');
  assert.ok(Date.parse(payment.expiresAt) > Date.now());
});

test('agent pays, server verifies on (mock) chain, data is served', async () => {
  const r = await agent.fetch(`${base}/api/network`);
  assert.equal(r.ok, true);
  assert.equal(r.data.latestLedger, 12345);
  assert.equal(r.payment.amountXlm, '0.1');
  assert.equal(payCalls, 1);
  // Replay the exact same proof: one payment, one call.
  const again = await fetch(`${base}/api/network`, {
    headers: { 'x-payment-tx': r.payment.txHash, 'x-payment-nonce': r.payment.nonce },
  });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error, 'replay_rejected');
});

test('proof for one endpoint cannot unlock another', async () => {
  const { payment } = await (await fetch(`${base}/api/network`)).json();
  const hash = 'f'.repeat(64);
  chain.txs.set(hash, { memo: payment.memo, amount: '0.1', to: merchant.publicKey(), from: agentKp.publicKey() });
  const res = await fetch(`${base}/api/orderbook`, {
    headers: { 'x-payment-tx': hash, 'x-payment-nonce': payment.nonce },
  });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, 'endpoint_mismatch');
});

test('underpayment and wrong memo are rejected by verification', async () => {
  for (const [i, mutate] of [[1, (p) => ({ amount: '0.01', memo: p.memo })],
                             [2, () => ({ amount: '0.1', memo: 'll:not-the-nonce' })]]) {
    const { payment } = await (await fetch(`${base}/api/network`)).json();
    const hash = String(i).repeat(64).replace(/./g, (c, j) => (j ? 'e' : c));
    chain.txs.set(hash, { ...mutate(payment), to: merchant.publicKey(), from: agentKp.publicKey() });
    const res = await fetch(`${base}/api/network`, {
      headers: { 'x-payment-tx': hash, 'x-payment-nonce': payment.nonce },
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, 'payment_invalid');
  }
});

test('expired nonce is gone, unknown nonce is forbidden', async () => {
  const { payment } = await (await fetch(`${base}/api/network`)).json();
  tollgate.nonces.nonces[payment.nonce].expiresAt = Date.now() - 1;
  tollgate.nonces.save();
  const expired = await fetch(`${base}/api/network`, {
    headers: { 'x-payment-tx': 'a'.repeat(64), 'x-payment-nonce': payment.nonce },
  });
  assert.equal(expired.status, 410);
  const unknown = await fetch(`${base}/api/network`, {
    headers: { 'x-payment-tx': 'a'.repeat(64), 'x-payment-nonce': 'deadbeef' },
  });
  assert.equal(unknown.status, 403);
});

test('leash refusals never reach the payment function', async () => {
  const before = payCalls;
  // 5 XLM premium vs 1 XLM cap (account check is mocked as existing)
  const premium = await agent.fetch(`${base}/api/premium-report?address=${merchant.publicKey()}`);
  assert.equal(premium.reason, 'per_call_cap');
  writeFileSync(join(stateDir, 'KILL'), 'x');
  assert.equal((await agent.fetch(`${base}/api/network`)).reason, 'kill_switch');
  rmSync(join(stateDir, 'KILL'));
  assert.equal(payCalls, before, 'a refusal must not build or sign anything');
});

test('dashboard status shows only recorded events', async () => {
  const s = await (await fetch(`${base}/api/status`)).json();
  assert.equal(s.merchant, merchant.publicKey());
  assert.equal(s.spent24hXlm, '0.1');
  assert.ok(s.events.some((e) => e.type === 'payment'));
  assert.ok(s.events.some((e) => e.type === 'replay_rejected'));
  assert.ok(s.events.some((e) => e.type === 'refusal' && e.reason === 'per_call_cap'));
  assert.equal(JSON.stringify(s).includes(agentKp.secret()), false);
});

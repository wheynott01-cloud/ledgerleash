import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NonceStore, EventLog, SpendLedger } from '../src/store.js';

const dir = () => mkdtempSync(join(tmpdir(), 'ledgerleash-'));

test('nonce memo fits Stellar 28-byte text memo and binds terms', () => {
  const store = new NonceStore(dir());
  const r = store.issue({ endpoint: '/api/network', amountXlm: '0.1', destination: 'GXXX' });
  assert.ok(Buffer.byteLength(r.memo) <= 28);
  assert.equal(r.memo, `ll:${r.nonce}`);
  assert.equal(r.endpoint, '/api/network');
  assert.ok(r.expiresAt > r.issuedAt);
});

test('a nonce redeems exactly once — including after a restart', () => {
  const d = dir();
  const r = new NonceStore(d).issue({ endpoint: '/api/network', amountXlm: '0.1', destination: 'GXXX' });
  assert.equal(new NonceStore(d).redeem(r.nonce, 'a'.repeat(64)), true);
  // Fresh instance = server restart. The spent payment must stay spent.
  assert.equal(new NonceStore(d).redeem(r.nonce, 'a'.repeat(64)), false);
  assert.equal(new NonceStore(d).get(r.nonce).redeemedTx, 'a'.repeat(64));
});

test('nonces are unique', () => {
  const store = new NonceStore(dir());
  const seen = new Set(Array.from({ length: 500 },
    () => store.issue({ endpoint: '/x', amountXlm: '0.1', destination: 'G' }).nonce));
  assert.equal(seen.size, 500);
});

test('event log and spend ledger persist', () => {
  const d = dir();
  new EventLog(d).append({ type: 'refusal', reason: 'daily_budget' });
  new SpendLedger(d).record({ amountXlm: '0.25', endpoint: '/api/orderbook' });
  assert.equal(new EventLog(d).all()[0].reason, 'daily_budget');
  assert.equal(new SpendLedger(d).all()[0].amountXlm, '0.25');
});

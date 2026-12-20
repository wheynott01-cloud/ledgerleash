import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePolicy, spentInWindow, DAY_MS } from '../src/policy.js';
import { toStroops, fromStroops } from '../src/money.js';

const MERCHANT = 'G' + 'A'.repeat(55);
const POLICY = { perCallCapXlm: '1', dailyBudgetXlm: '1', allowlist: [MERCHANT], endpointPrefixes: ['/api/'] };
const req = (over = {}) => ({ amountXlm: '0.25', destination: MERCHANT, endpoint: '/api/orderbook', ...over });
const NOW = 1_800_000_000_000;

test('money: stroop math is exact', () => {
  assert.equal(toStroops('0.1') + toStroops('0.2'), toStroops('0.3')); // floats fail this
  assert.equal(fromStroops(toStroops('0.2500000')), '0.25');
  assert.equal(fromStroops(toStroops('5')), '5');
  assert.throws(() => toStroops('0.12345678')); // more than 7 decimals
  assert.throws(() => toStroops('-1'));
  assert.throws(() => toStroops('lots'));
});

test('leash allows a sane call and reports what remains', () => {
  const v = evaluatePolicy(POLICY, req(), [{ ts: NOW - 1000, amountXlm: '0.1' }], NOW);
  assert.equal(v.allowed, true);
  assert.equal(v.spent24hXlm, '0.1');
  assert.equal(v.remainingXlm, '0.65');
});

test('kill switch beats everything', () => {
  const v = evaluatePolicy({ ...POLICY, killSwitch: true }, req({ amountXlm: '0.0000001' }), [], NOW);
  assert.deepEqual([v.allowed, v.reason], [false, 'kill_switch']);
});

test('non-allowlisted merchant is refused even for dust', () => {
  const v = evaluatePolicy(POLICY, req({ destination: 'G' + 'B'.repeat(55), amountXlm: '0.01' }), [], NOW);
  assert.equal(v.reason, 'merchant_not_allowlisted');
});

test('endpoint outside approved prefixes is refused', () => {
  assert.equal(evaluatePolicy(POLICY, req({ endpoint: '/admin/drain' }), [], NOW).reason,
    'endpoint_not_allowlisted');
});

test('per-call cap: at the cap is fine, one stroop over is not', () => {
  assert.equal(evaluatePolicy(POLICY, req({ amountXlm: '1' }), [], NOW).allowed, true);
  assert.equal(evaluatePolicy(POLICY, req({ amountXlm: '1.0000001' }), [], NOW).reason, 'per_call_cap');
  assert.equal(evaluatePolicy(POLICY, req({ amountXlm: '5' }), [], NOW).reason, 'per_call_cap');
});

test('rolling 24h budget counts only the window, and names the numbers', () => {
  const history = [
    { ts: NOW - DAY_MS - 1, amountXlm: '0.9' }, // aged out
    { ts: NOW - 60_000, amountXlm: '0.85' },
  ];
  assert.equal(fromStroops(spentInWindow(history, NOW)), '0.85');
  const v = evaluatePolicy(POLICY, req({ amountXlm: '0.25' }), history, NOW);
  assert.equal(v.reason, 'daily_budget');
  assert.match(v.detail, /0\.15 XLM remaining/);
  assert.equal(evaluatePolicy(POLICY, req({ amountXlm: '0.15' }), history, NOW).allowed, true);
});

test('a thousand tiny calls cannot sneak past the budget', () => {
  const history = Array.from({ length: 999 }, () => ({ ts: NOW - 1000, amountXlm: '0.001' }));
  assert.equal(evaluatePolicy(POLICY, req({ amountXlm: '0.001' }), history, NOW).allowed, true);
  history.push({ ts: NOW - 1000, amountXlm: '0.001' });
  assert.equal(evaluatePolicy(POLICY, req({ amountXlm: '0.001' }), history, NOW).reason, 'daily_budget');
});

test('garbage amounts are refused, never guessed', () => {
  for (const amountXlm of ['0', '-5', 'free', '', '1e9']) {
    assert.equal(evaluatePolicy(POLICY, req({ amountXlm }), [], NOW).allowed, false, amountXlm);
  }
});

// The leash: a spend policy evaluated BEFORE any transaction is built or
// signed. If this function says no, no key is touched and nothing is sent.
//
// Rules, in order:
//   1. kill switch        — owner can freeze the agent instantly
//   2. merchant allowlist — only destinations the owner approved
//   3. endpoint allowlist — optional path prefixes
//   4. per-call cap       — one call can never cost more than X
//   5. rolling 24h budget — total spend in the last 24h can never exceed Y
//
// Pure function: spend history and the clock are passed in, so every rule
// is unit-testable without a network.

import { toStroops, fromStroops } from './money.js';

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @param {object} policy  { perCallCapXlm, dailyBudgetXlm, allowlist: string[],
 *                           endpointPrefixes?: string[], killSwitch?: boolean }
 * @param {object} request { amountXlm, destination, endpoint }
 * @param {Array<{ts:number, amountXlm:string}>} spendHistory  past payments
 * @param {number} now     epoch ms
 * @returns {{allowed:true, spent24hXlm:string, remainingXlm:string}
 *          | {allowed:false, reason:string, detail:string}}
 */
export function evaluatePolicy(policy, request, spendHistory = [], now = Date.now()) {
  const refuse = (reason, detail) => ({ allowed: false, reason, detail });

  if (policy.killSwitch) {
    return refuse('kill_switch', 'kill switch is on — agent spending is frozen by the owner');
  }

  const allowlist = policy.allowlist ?? [];
  if (!allowlist.includes(request.destination)) {
    return refuse(
      'merchant_not_allowlisted',
      `destination ${short(request.destination)} is not on the owner allowlist (${allowlist.length} merchant(s) approved)`,
    );
  }

  if (policy.endpointPrefixes?.length) {
    const ok = policy.endpointPrefixes.some((p) => request.endpoint.startsWith(p));
    if (!ok) {
      return refuse('endpoint_not_allowlisted',
        `endpoint ${request.endpoint} does not match approved prefixes ${policy.endpointPrefixes.join(', ')}`);
    }
  }

  let amount;
  try {
    amount = toStroops(request.amountXlm);
  } catch {
    return refuse('invalid_amount', `unparseable amount: ${request.amountXlm}`);
  }
  if (amount <= 0n) return refuse('invalid_amount', 'amount must be positive');

  const cap = toStroops(policy.perCallCapXlm);
  if (amount > cap) {
    return refuse('per_call_cap',
      `${request.amountXlm} XLM exceeds the per-call cap of ${policy.perCallCapXlm} XLM`);
  }

  const spent = spentInWindow(spendHistory, now);
  const budget = toStroops(policy.dailyBudgetXlm);
  if (spent + amount > budget) {
    return refuse('daily_budget',
      `${request.amountXlm} XLM would exceed the rolling 24h budget: ` +
      `${fromStroops(spent)} of ${policy.dailyBudgetXlm} XLM already spent, ` +
      `${fromStroops(budget - spent)} XLM remaining`);
  }

  return {
    allowed: true,
    spent24hXlm: fromStroops(spent),
    remainingXlm: fromStroops(budget - spent - amount),
  };
}

/** Total stroops spent in the rolling 24h window ending at `now`. */
export function spentInWindow(spendHistory, now = Date.now()) {
  return spendHistory
    .filter((e) => now - e.ts < DAY_MS && e.ts <= now)
    .reduce((sum, e) => sum + toStroops(e.amountXlm), 0n);
}

export function short(key) {
  return key && key.length > 12 ? `${key.slice(0, 6)}…${key.slice(-4)}` : key;
}

// The agent SDK. One call — `agent.fetch(url)` — and the whole 402 dance
// happens underneath: read the terms, run them past the leash, pay on
// Stellar testnet if (and only if) the leash allows it, retry with proof.
//
// The agent's key is only ever used after evaluatePolicy() says yes. A
// refusal is returned, not thrown, and is written to the event log with its
// reason — the owner can always see what the agent tried to buy.

import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluatePolicy } from './policy.js';
import { SpendLedger, EventLog } from './store.js';
import { payXlm, explorerTx } from './stellar.js';

export class LeashedAgent {
  /**
   * @param {object} cfg
   * @param {{publicKey:string, secret:string}} cfg.keypair  agent testnet keypair
   * @param {object} cfg.policy  { perCallCapXlm, dailyBudgetXlm, allowlist, endpointPrefixes? }
   * @param {string} cfg.stateDir  where spend ledger / events / KILL file live
   * @param {Function} [cfg.payImpl]  injectable for tests; defaults to real testnet payment
   */
  constructor({ keypair, policy, stateDir, payImpl = payXlm }) {
    this.keypair = keypair;
    this.policy = policy;
    this.stateDir = stateDir;
    this.payImpl = payImpl;
    this.ledger = new SpendLedger(stateDir);
    this.events = new EventLog(stateDir);
    // Publish the public policy (never the key) so the dashboard can show it.
    writeFileSync(join(stateDir, 'leash.json'), JSON.stringify({
      agent: keypair.publicKey,
      perCallCapXlm: policy.perCallCapXlm,
      dailyBudgetXlm: policy.dailyBudgetXlm,
      allowlist: policy.allowlist,
      endpointPrefixes: policy.endpointPrefixes ?? [],
    }, null, 2));
  }

  /** Kill switch: a file, so the owner can freeze the agent from any
   *  terminal with `touch .ledgerleash/KILL` — no restart, no API. */
  killSwitchOn() {
    return Boolean(this.policy.killSwitch) || existsSync(join(this.stateDir, 'KILL'));
  }

  /**
   * Fetch a (possibly paid) URL.
   * @returns {Promise<{ok:true, status:number, data:object, payment?:object}
   *          | {ok:false, refused?:true, reason:string, detail?:string, status?:number}>}
   */
  async fetch(url) {
    const first = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (first.status !== 402) {
      const body = await first.json().catch(() => ({}));
      return first.ok
        ? { ok: true, status: first.status, data: body }
        : { ok: false, status: first.status, reason: body.error ?? 'http_error', detail: body.detail };
    }

    const { payment: terms } = await first.json();
    const endpoint = terms.endpoint ?? new URL(url).pathname;

    const verdict = evaluatePolicy(
      { ...this.policy, killSwitch: this.killSwitchOn() },
      { amountXlm: terms.amountXlm, destination: terms.destination, endpoint },
      this.ledger.all(),
    );
    if (!verdict.allowed) {
      this.events.append({ type: 'refusal', endpoint, amountXlm: terms.amountXlm,
        destination: terms.destination, reason: verdict.reason, detail: verdict.detail });
      return { ok: false, refused: true, reason: verdict.reason, detail: verdict.detail, terms };
    }

    // Leash says yes — now, and only now, the key is used.
    const txHash = await this.payImpl({
      secret: this.keypair.secret,
      destination: terms.destination,
      amountXlm: terms.amountXlm,
      memo: terms.memo,
    });
    this.ledger.record({ amountXlm: terms.amountXlm, endpoint, txHash, destination: terms.destination });

    const retry = await fetch(url, {
      headers: { 'x-payment-tx': txHash, 'x-payment-nonce': terms.nonce },
      signal: AbortSignal.timeout(60_000),
    });
    const body = await retry.json().catch(() => ({}));
    if (!retry.ok) {
      return { ok: false, status: retry.status, reason: body.error ?? 'redemption_failed',
        detail: body.reason ?? body.detail, txHash };
    }
    return {
      ok: true, status: 200, data: body.data,
      payment: { ...body._payment, nonce: terms.nonce, explorer: explorerTx(txHash) },
      remainingXlm: verdict.remainingXlm,
    };
  }
}

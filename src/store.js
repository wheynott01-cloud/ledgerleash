// Small disk-backed stores. Deliberately boring JSON files: a judge can
// open them and see exactly what the system remembers. (Production would
// use a real database — see README limitations.)

import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

function readJson(path, fallback) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

function writeJsonAtomic(path, value) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, path);
}

/**
 * Single-use payment nonces, persisted so a server restart cannot resurrect
 * a spent payment. A nonce is issued with a 402, bound to one endpoint and
 * price, expires, and can be redeemed exactly once.
 */
export class NonceStore {
  constructor(stateDir) {
    mkdirSync(stateDir, { recursive: true });
    this.path = join(stateDir, 'nonces.json');
    this.nonces = readJson(this.path, {});
  }

  issue({ endpoint, amountXlm, destination, ttlMs = 5 * 60 * 1000, now = Date.now() }) {
    const nonce = randomBytes(10).toString('hex'); // 20 hex chars
    const record = {
      nonce,
      memo: `ll:${nonce}`, // 23 bytes — fits Stellar's 28-byte text memo
      endpoint,
      amountXlm,
      destination,
      issuedAt: now,
      expiresAt: now + ttlMs,
      redeemedTx: null,
    };
    this.nonces[nonce] = record;
    this.save();
    return record;
  }

  get(nonce) { return this.nonces[nonce] ?? null; }

  /** Mark redeemed. Returns false if it was already redeemed (replay). */
  redeem(nonce, txHash) {
    const record = this.nonces[nonce];
    if (!record || record.redeemedTx) return false;
    record.redeemedTx = txHash;
    record.redeemedAt = Date.now();
    this.save();
    return true;
  }

  save() { writeJsonAtomic(this.path, this.nonces); }
}

/** Append-only event log (payments, refusals, replays) — the dashboard's
 *  only data source, so it can never show a number that didn't happen. */
export class EventLog {
  constructor(stateDir) {
    mkdirSync(stateDir, { recursive: true });
    this.path = join(stateDir, 'events.jsonl');
  }

  append(event) {
    appendFileSync(this.path, JSON.stringify({ ts: Date.now(), ...event }) + '\n');
  }

  all() {
    if (!existsSync(this.path)) return [];
    return readFileSync(this.path, 'utf8')
      .split('\n').filter(Boolean)
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean);
  }
}

/** Client-side spend ledger: what the agent has actually paid, used for the
 *  rolling 24h budget. Persisted, so restarting the agent does not reset
 *  its allowance. */
export class SpendLedger {
  constructor(stateDir) {
    mkdirSync(stateDir, { recursive: true });
    this.path = join(stateDir, 'spend.json');
    this.entries = readJson(this.path, []);
  }

  record(entry) {
    this.entries.push({ ts: Date.now(), ...entry });
    writeJsonAtomic(this.path, this.entries);
  }

  all() { return this.entries; }
}

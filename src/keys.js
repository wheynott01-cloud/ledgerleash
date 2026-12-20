// Local testnet keypairs, generated once and kept in .ledgerleash/keys.json
// (gitignored, mode 0600). Secrets are never printed, logged, or returned
// by any HTTP endpoint — only public keys leave this module's callers.

import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';

export function loadOrCreateKeys(stateDir) {
  mkdirSync(stateDir, { recursive: true });
  const path = join(stateDir, 'keys.json');
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));

  const make = () => {
    const kp = Keypair.random();
    return { publicKey: kp.publicKey(), secret: kp.secret() };
  };
  const keys = { merchant: make(), agent: make(), createdAt: new Date().toISOString() };
  writeFileSync(path, JSON.stringify(keys, null, 2), { mode: 0o600 });
  chmodSync(path, 0o600);
  return keys;
}

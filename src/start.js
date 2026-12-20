// Run just the tollgate + dashboard (no scripted agent).
//   npm start            → http://localhost:4020
// Try it:  curl -i localhost:4020/api/network     (you will get a 402)

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadOrCreateKeys } from './keys.js';
import { createTollgate } from './server.js';
import { ensureFunded } from './stellar.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STATE = process.env.LEDGERLEASH_STATE || join(ROOT, '.ledgerleash');
const keys = loadOrCreateKeys(STATE);
await ensureFunded(keys.merchant.publicKey, { log: console.log });
const tollgate = createTollgate({ merchantPublicKey: keys.merchant.publicKey, stateDir: STATE });
const port = await tollgate.listen(Number(process.env.PORT || 4020));
console.log(`LedgerLeash tollgate on http://localhost:${port}/  (merchant ${keys.merchant.publicKey})`);
console.log(`Try: curl -i http://localhost:${port}/api/network`);

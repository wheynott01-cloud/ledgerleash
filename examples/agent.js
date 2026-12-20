// The whole SDK surface an agent developer touches.
// (Assumes `npm run demo` or `npm start` has created local testnet keys,
//  and a tollgate is running on :4020.)

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadOrCreateKeys } from '../src/keys.js';
import { LeashedAgent } from '../src/client.js';

const STATE = join(dirname(fileURLToPath(import.meta.url)), '..', '.ledgerleash');
const keys = loadOrCreateKeys(STATE);

const agent = new LeashedAgent({
  keypair: keys.agent,
  stateDir: STATE,
  policy: {
    perCallCapXlm: '0.5',                    // one call can never cost more
    dailyBudgetXlm: '2',                     // rolling 24h allowance
    allowlist: [keys.merchant.publicKey],    // only merchants the owner approved
    endpointPrefixes: ['/api/'],
  },
});

const result = await agent.fetch('http://localhost:4020/api/orderbook');
if (result.ok) {
  console.log('XLM/USDC mid:', result.data.mid, '· paid tx:', result.payment.txHash);
} else {
  // Refusals are data, not exceptions — hand the reason back to the model.
  console.log('Leash said no:', result.reason, '—', result.detail);
}

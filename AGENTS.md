# AGENTS.md

LedgerLeash: pay-per-call API tollgate for AI agents on Stellar testnet,
with a client-side spending leash. Node ≥ 20, one dependency
(`@stellar/stellar-sdk`), ESM, no build step.

## Run

```bash
npm install && npm run demo   # full demo, dashboard at http://localhost:4020/
DEMO_EXIT=1 npm run demo      # same, then exit (CI / scripted checks)
npm test                      # 22 tests, no network
npm start                     # tollgate + dashboard only
```

Env: `PORT` (default 4020), `LEDGERLEASH_STATE` (default `.ledgerleash/`),
`DEMO_EXIT=1`.

## Rules for working in this repo

- Testnet only. The Horizon URL and network passphrase in `src/stellar.js`
  are constants on purpose — never make them configurable.
- Never print, log, or commit secret keys. They live in
  `.ledgerleash/keys.json` (gitignored, 0600). Public keys and tx hashes are fine.
- A payment is never sent twice: `payXlm` signs once, submits once, and
  polls the locally computed hash on unknown outcomes. Do not add automatic
  payment retries anywhere. Before re-running anything after a payment
  error, check the ledger for the hash/account first.
- The leash (`src/policy.js`) stays pure and network-free; every rule
  change needs a test. Money math in stroops (`BigInt`), never floats.
- The dashboard shows only recorded events from `events.jsonl`. No
  placeholder or illustrative numbers, ever.
- Refusals must happen before signing. If a change makes a refusal path
  touch the key, it's wrong.

## Map

`src/policy.js` leash · `src/server.js` tollgate · `src/client.js` SDK ·
`src/stellar.js` chain plumbing · `src/data.js` paid endpoints ·
`src/store.js` persistence · `src/demo.js` demo · `public/index.html`
dashboard · `test/` node:test suites (mocked Horizon for the 402 flow).

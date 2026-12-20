# 🐕 LedgerLeash

**A pay-per-call API tollgate for AI agents on Stellar — with a spending leash.**

> x402 gives agents wallets. **LedgerLeash gives owners a leash.**

An agent can buy API calls with real Stellar payments and zero signup: no
account, no API key, no card. But it can only ever spend what its owner
allowed — per-call cap, rolling 24h budget, merchant allowlist, kill
switch — and every refusal happens **before signing**, so a runaway,
prompt-injected, or just plain buggy agent physically cannot drain the
wallet.

Built for **Stellar Hacks: Full Orbit** (agents got wallets / x402 / MPP
theme). Testnet only. No real money anywhere in this repo.

![LedgerLeash dashboard after the demo: 3 paid calls verified on-chain, 4 leash refusals, 1 replay rejected](docs/dashboard.png)

*The dashboard after one demo run. Every number is a recorded event; every
payment links to stellar.expert. Refusals have no transaction to link —
that is the point.*

## Run it (one command)

Requires Node.js ≥ 20. No keys, no faucet visit, no configuration:

```bash
npm install && npm run demo
```

That creates and Friendbot-funds two testnet accounts (first run only),
starts the tollgate, and lets a leashed agent loose on it — 8 narrated
steps, ~20–40 seconds, then leaves the dashboard running at
**http://localhost:4020/** (Ctrl-C to stop).

| # | What the agent tries | What happens |
|---|---|---|
| 1 | Buy live network stats, 0.1 XLM | 402 → leash OK → paid on testnet → verified on Horizon → data |
| 2 | Buy the XLM/USDC SDEX orderbook, 0.25 XLM | paid, verified, real orderbook served |
| 3 | Buy an account report on the testnet USDC issuer, 0.5 XLM | paid, verified, report served |
| 4 | Replay payment #1 for a free second call | **HTTP 409** — single-use nonce |
| 5 | Buy the 5 XLM premium report | **refused**: per-call cap (1 XLM) |
| 6 | Pay a lookalike merchant's wallet | **refused**: not on the allowlist |
| 7 | Spend while the owner flipped the kill switch | **refused**: frozen |
| 8 | One more call than the 24h budget covers | **refused**: 0.85/1 XLM spent, 0.15 left |

Other commands:

```bash
npm test        # 22 unit/integration tests, no network needed
npm start       # just the tollgate + dashboard
curl -i localhost:4020/api/network    # see a raw 402 for yourself
DEMO_EXIT=1 npm run demo              # demo, then exit (CI)
```

## Proof it runs on Stellar testnet

From our run on 2026-12-19 (UTC). Your demo run will produce your own —
the script prints explorer links for everything it does.

| Call | Price | Ledger | Transaction |
|---|---|---|---|
| `GET /api/network` | 0.1 XLM | 6338466 | [`040697b5…6c0c85`](https://stellar.expert/explorer/testnet/tx/040697b5199cece8701b37f5a1c3554c5fc70eecbae844e7dc88947ba56c0c85) |
| `GET /api/orderbook` | 0.25 XLM | 6338467 | [`c3cb2ba8…1c232c`](https://stellar.expert/explorer/testnet/tx/c3cb2ba8d9b3b5579158fd5c8c286d11f6cce70145c6031c7ad33e93f21c232c) |
| `GET /api/account/GBBD47…` | 0.5 XLM | 6338468 | [`ff2cfd93…b7a2c0`](https://stellar.expert/explorer/testnet/tx/ff2cfd9331da55ac31d6ecca7cabc27f157f624d3f3bccc871f412717cb7a2c0) |

Agent: [`GDXHUP6B…7MKVQH`](https://stellar.expert/explorer/testnet/account/GDXHUP6BSK3PW53XQLFWU2NAXVJXEQBXVJ4G4FJIYO6Z2DBUCW7MKVQH) ·
Merchant: [`GDG57MRB…7VIBT7FKF`](https://stellar.expert/explorer/testnet/account/GDG57MRBZCXMX7CIUILRWJE2O6245BTRW7BEF2RBNCP42UN7VIBT7FKF)

Open any transaction and you'll see the design in one glance: a native XLM
payment to the merchant with a text memo `ll:<nonce>`. That memo is the
entire credential system.

## The problem

2026 is the year agents got wallets. x402 and MPP made "HTTP 402, pay,
retry" a real pattern, and Stellar is a natural rail for it: ~5-second
finality, fees around a hundred-thousandth of a dollar, native stablecoins.

But handing an LLM a funded wallet is where every owner hesitates — and
they're right to. The failure modes aren't hypothetical:

- a prompt injection in a webpage tells the agent to buy the "premium" tier;
- a retry loop burns the budget at 3 a.m., 0.25 at a time;
- a lookalike API quotes the same prices, payable to a different wallet;
- the model simply misreads a price by 100×.

Payment protocols answer *"can the agent pay?"* Nobody's layer answers
*"should it, how much in total, to whom — and can I stop it right now?"*
That layer is a leash, and it has to live **below** the model, in code the
model cannot talk its way around.

## How it works

```mermaid
sequenceDiagram
    participant A as AI agent
    participant L as Leash (client SDK)
    participant T as Tollgate (API server)
    participant S as Stellar testnet
    A->>T: GET /api/orderbook
    T-->>A: 402 { amountXlm, destination, memo: "ll:nonce", expiresAt }
    A->>L: evaluate policy (cap · budget · allowlist · kill switch)
    alt leash says no
        L-->>A: refusal + reason (nothing signed, no tx exists)
    else leash says yes
        L->>S: XLM payment with memo ll:nonce
        A->>T: GET /api/orderbook + X-Payment-Tx + X-Payment-Nonce
        T->>S: verify on Horizon: successful? amount? destination? memo?
        T-->>A: 200 data (nonce redeemed — replay gets 409)
    end
```

**The tollgate** (`src/server.js`, plain `node:http`) sells API calls. An
unpaid request gets HTTP 402 with machine-readable terms: price,
destination, a single-use nonce bound to that exact endpoint and price,
and a 5-minute expiry. A request with proof is believed only after
Horizon agrees — transaction successful, native XLM payment of at least
the quoted amount, to the merchant, carrying exactly that memo. The nonce
store is persisted to disk, so restarting the server cannot resurrect a
spent payment. Goods are validated *before* charging: ask for a report on
an account that doesn't exist and you get a free 404, not a bill.

**The leash** (`src/policy.js`) is a pure function evaluated before any
key is touched:

1. **Kill switch** — `touch .ledgerleash/KILL` freezes the agent from any
   terminal. No restart, no API, no cooperation from the model required.
2. **Merchant allowlist** — only destinations the owner approved, even for dust.
3. **Endpoint allowlist** — approved path prefixes.
4. **Per-call cap** — one call can never cost more than X.
5. **Rolling 24h budget** — a thousand tiny calls cannot sneak past it
   (there's a test named exactly that).

All money math is in stroops as `BigInt` — no payment decision ever
depends on floating point. The spend ledger persists, so restarting the
agent doesn't reset its allowance. Refusals are returned as data with a
machine-readable reason, so an agent framework can hand the reason back to
the model: *"daily_budget: 0.85 of 1 XLM already spent"* is something an
LLM can plan around.

**The SDK** is one call (`examples/agent.js`):

```js
const agent = new LeashedAgent({
  keypair, stateDir,
  policy: {
    perCallCapXlm: '0.5',
    dailyBudgetXlm: '2',
    allowlist: [merchantPublicKey],
    endpointPrefixes: ['/api/'],
  },
});
const r = await agent.fetch('http://localhost:4020/api/orderbook');
// r.ok → r.data + r.payment.txHash · refused → r.reason + r.detail
```

**The paid goods are real data**, read live from Horizon at request time:
network stats (latest ledger, fees, capacity), the actual XLM/USDC
orderbook on testnet SDEX with mid and spread, and account reports with
derived risk notes (signers, home domain, clawback flags, recent
payments). Honest framing: these are *demo merchants* — the data is
public, so nobody should pay for it in production. They exist so the
payment, verification, and leash logic run against something true instead
of lorem ipsum. Point the tollgate at a proprietary dataset, a model
endpoint, or a data feed and nothing else changes.

## Why Stellar, specifically

- **Text memos** make the nonce binding trivial and human-auditable — the
  credential is readable in any explorer.
- **5-second finality and sub-cent fees** are what per-call pricing needs;
  a 0.1 XLM call with a 0.001 XLM fee bid is sane here and absurd on most rails.
- **Horizon as the verifier** — the merchant needs no indexer, no webhook
  trust, no facilitator. One GET settles "did they pay?"
- The roadmap is native to the ecosystem: USDC pricing, and moving the
  policy itself into a **Soroban smart account** so the leash is enforced
  by the network, not just by client code (see below).

## Security notes

- **A payment is never sent twice.** The envelope is signed once, its hash
  computed locally, the XDR POSTed once. If submission times out, the
  outcome is *unknown*, not failed — so the client polls for that exact
  hash past the transaction's timebound and checks the account sequence
  before declaring anything. No code path automatically re-pays.
  (`src/stellar.js` — we hit a real 60-second SDK submit hang during
  development; this discipline is the scar tissue.)
- Secrets live in `.ledgerleash/keys.json` (gitignored, mode 0600), are
  never logged, and never appear in any HTTP response — a test asserts the
  dashboard payload doesn't contain the agent secret.
- Testnet is hard-coded, not configurable: no env var can point this at mainnet.
- Exact memo, ≥ quoted amount, exact destination, single-use, expiring,
  endpoint-bound nonces. Underpayment, wrong memo, cross-endpoint proof,
  expired and unknown nonces are all tested rejections.
- The dashboard reads only the append-only event log. It cannot display a
  payment that didn't happen.

## Honest limitations

- **Testnet XLM only.** No USDC yet, no mainnet, not audited. Do not put
  real money behind this code as-is.
- **The leash is client-side.** It constrains an agent that uses the SDK;
  it does not constrain someone who extracts the key. That's the right
  threat model for "my agent went rogue", and the wrong one for "my host
  was compromised". The Soroban smart-account version (below) closes that gap.
- **JSON files, not a database.** Nonces, events, and spend are small
  disk files — deliberately inspectable for judges, not built for
  concurrent merchants or high volume.
- **Demo merchants** selling public Horizon data, as said above. Prices
  (0.1–5 XLM) are chosen to make the leash demo legible, not as a market claim.
- **Our own 402 dialect** (`ledgerleash/1`), x402-inspired but not
  wire-compatible with x402/MPP facilitators yet.
- One payment per call means one ledger close per call (~5s). Fine for
  data and reports; streaming micropayments would want channels or batched settlement.
- If Horizon is down, paid calls fail closed. The demo resets its local
  ledgers each run for reproducibility (keys and funding are reused);
  production persistence is the same code without the reset.

## Roadmap

1. **USDC pricing** — same flow, `credit_alphanum4` asset, prices owners think in.
2. **x402 / MPP compatibility** — speak the standard headers so any
   x402 agent can buy from a LedgerLeash tollgate, and the leash can wrap
   any x402 client.
3. **Soroban policy account** — the big one: cap, budget, allowlist, and
   kill switch as a smart-account `__check_auth`, so the network itself
   refuses an over-budget signature even if the client is compromised.
   The policy function in `src/policy.js` is already pure and portable —
   that's deliberate.
4. **Owner approvals** — over-cap calls don't just die; they queue for a
   one-tap human yes/no, with the 402 terms as the approval card.
5. **Receipts** — signed merchant receipts per call, so agent spend is
   auditable accounting, not just a list of hashes.

## Code map

```
src/policy.js    the leash — pure, fully unit-tested, no network
src/money.js     stroop-exact XLM math (BigInt)
src/store.js     persisted nonces, event log, spend ledger
src/stellar.js   Horizon reads, Friendbot, pay-once, verify-on-chain
src/data.js      the paid goods (live Horizon data)
src/server.js    the tollgate: 402 terms, verification, dashboard API
src/client.js    LeashedAgent SDK — agent.fetch(url)
src/demo.js      the one-command, 8-step demo
public/index.html  dashboard (no build step, no external assets)
test/            22 tests: policy, store, full 402 flow vs mocked Horizon
examples/agent.js  the whole SDK surface
```

One runtime dependency: `@stellar/stellar-sdk`. Everything else is Node.

## License

MIT

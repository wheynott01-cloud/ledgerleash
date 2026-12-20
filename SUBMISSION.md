# DoraHacks submission draft — Stellar Hacks: Full Orbit

> Internal draft. Paste into DoraHacks, replace the bracketed placeholders,
> delete this note. (This file can stay in the repo or be removed before
> pushing — either is fine.)

## Project name

LedgerLeash

## Tagline / one-liner

x402 gives agents wallets. LedgerLeash gives owners a leash — pay-per-call
APIs on Stellar where an AI agent physically cannot overspend.

## Theme

Agents got wallets (x402 / MPP agent payments)

## Description

2026 is the year agents got wallets, and Stellar is a natural rail for
per-call payments: ~5-second finality, sub-cent fees, native stablecoins,
and Horizon as a built-in verifier. But handing an LLM a funded wallet is
where every owner hesitates — a prompt injection, a retry loop at 3 a.m.,
a lookalike API payable to a different wallet, or a price misread by 100×
can drain it. Payment protocols answer "can the agent pay?" LedgerLeash
answers "should it, how much in total, to whom — and can I stop it right
now?"

LedgerLeash is two halves, both running on Stellar testnet today:

**A tollgate** that sells API calls with zero signup. An unpaid request
gets HTTP 402 with machine-readable terms — price, destination, a
single-use nonce bound to that exact endpoint, and a 5-minute expiry. The
agent pays in XLM with the nonce in the text memo and retries with the tx
hash; the server believes nothing until Horizon confirms the payment was
successful, for at least the quoted amount, to the merchant, with exactly
that memo. Nonces persist to disk, so replays get HTTP 409 even across
restarts. The demo endpoints serve live data — network stats, the real
XLM/USDC orderbook on testnet SDEX, and account risk reports — priced
0.1 / 0.25 / 0.5 / 5 XLM.

**A leash** in the client SDK, evaluated before any key is touched:
kill switch (a file the owner can touch from any terminal), merchant
allowlist, endpoint allowlist, per-call cap, and a rolling 24h budget that
a thousand tiny calls cannot sneak past. All money math is stroop-exact
BigInt. Refusals return machine-readable reasons an LLM can plan around,
and no transaction exists for a refused spend — that is the point.

The one-command demo (`npm install && npm run demo`) funds fresh testnet
accounts via Friendbot, then runs 8 narrated steps: 3 real paid calls
verified on-chain, 1 replay rejected, and 4 spends stopped by the leash
(per-call cap, lookalike merchant, kill switch, exhausted budget). A live
dashboard shows only recorded events, each payment linking to
stellar.expert. 22 tests cover the policy, persistence, and the full 402
flow.

Honest status: testnet XLM only, demo merchants selling public Horizon
data, JSON-file stores, our own x402-inspired 402 dialect, client-side
enforcement, not audited. Roadmap: USDC pricing, x402/MPP wire
compatibility, owner one-tap approvals for over-cap calls, and the big
one — moving the policy into a Soroban smart account so the network
itself refuses an over-budget signature. The policy is already a pure,
portable function for exactly that reason.

## Proof (testnet transactions)

- 0.1 XLM — GET /api/network — https://stellar.expert/explorer/testnet/tx/040697b5199cece8701b37f5a1c3554c5fc70eecbae844e7dc88947ba56c0c85
- 0.25 XLM — GET /api/orderbook — https://stellar.expert/explorer/testnet/tx/c3cb2ba8d9b3b5579158fd5c8c286d11f6cce70145c6031c7ad33e93f21c232c
- 0.5 XLM — GET /api/account — https://stellar.expert/explorer/testnet/tx/ff2cfd9331da55ac31d6ecca7cabc27f157f624d3f3bccc871f412717cb7a2c0
- Agent account: https://stellar.expert/explorer/testnet/account/GDXHUP6BSK3PW53XQLFWU2NAXVJXEQBXVJ4G4FJIYO6Z2DBUCW7MKVQH

## How judges can run it

Node ≥ 20, then `npm install && npm run demo`. No keys or configuration —
accounts are created and Friendbot-funded automatically. Dashboard at
http://localhost:4020/. `npm test` runs 22 tests offline.

## Tech

Node.js (plain node:http), @stellar/stellar-sdk (only dependency),
Stellar testnet Horizon + Friendbot, vanilla HTML/CSS/JS dashboard,
node:test.

## Links

- GitHub (public, MIT): [PASTE REPO URL]
- Demo video (optional): [PASTE OR DELETE]
- Screenshot: docs/dashboard.png in the repo

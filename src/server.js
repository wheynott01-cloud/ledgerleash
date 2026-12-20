// The tollgate: an HTTP server that sells API calls for testnet XLM.
//
//   GET /api/network                  → 402 + machine-readable payment terms
//   GET /api/network  (with proof)    → payment verified on Horizon → data
//   same proof again                  → 409 replay rejected
//
// No accounts, no API keys, no signup: the payment IS the credential, and
// it is bound to one endpoint, one price, one nonce, and a 5-minute window.

import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StrKey } from '@stellar/stellar-sdk';
import { NonceStore, EventLog } from './store.js';
import { verifyPayment, accountExists, explorerTx } from './stellar.js';
import { networkStats, xlmUsdcOrderbook, accountReport } from './data.js';
import { spentInWindow } from './policy.js';
import { fromStroops } from './money.js';

export const PRICE_LIST = [
  { route: 'GET /api/network', priceXlm: '0.1', description: 'Live Stellar testnet network stats (latest ledger, fees, capacity)' },
  { route: 'GET /api/orderbook', priceXlm: '0.25', description: 'Live XLM/USDC orderbook from testnet SDEX, with mid and spread' },
  { route: 'GET /api/account/:address', priceXlm: '0.5', description: 'Account report: balances, signers, flags, recent payments, risk notes' },
  { route: 'GET /api/premium-report?address=…', priceXlm: '5', description: 'Everything above in one call (priced to trip a sane per-call cap)' },
];

const DASHBOARD = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'index.html');

function matchPaidRoute(url) {
  if (url.pathname === '/api/network') return { priceXlm: '0.1', kind: 'network' };
  if (url.pathname === '/api/orderbook') return { priceXlm: '0.25', kind: 'orderbook' };
  const acct = /^\/api\/account\/([A-Z2-7]{56})$/.exec(url.pathname);
  if (acct) return { priceXlm: '0.5', kind: 'account', address: acct[1] };
  if (url.pathname === '/api/premium-report') {
    return { priceXlm: '5', kind: 'premium', address: url.searchParams.get('address') };
  }
  return null;
}

async function serveData(route, opts) {
  switch (route.kind) {
    case 'network': return networkStats(opts);
    case 'orderbook': return xlmUsdcOrderbook(opts);
    case 'account': return accountReport(route.address, opts);
    case 'premium': {
      const [network, orderbook, account] = await Promise.all([
        networkStats(opts), xlmUsdcOrderbook(opts), accountReport(route.address, opts),
      ]);
      return { network, orderbook, account };
    }
  }
}

export function createTollgate({ merchantPublicKey, stateDir, fetchImpl } = {}) {
  const nonces = new NonceStore(stateDir);
  const events = new EventLog(stateDir);
  const horizonOpts = fetchImpl ? { fetchImpl } : {};

  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body, null, 2));
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' });

    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(readFileSync(DASHBOARD, 'utf8'));
    }

    if (url.pathname === '/api/status') {
      const read = (f, fb) => {
        try { return JSON.parse(readFileSync(join(stateDir, f), 'utf8')); } catch { return fb; }
      };
      const spend = read('spend.json', []);
      return json(res, 200, {
        network: 'stellar-testnet',
        merchant: merchantPublicKey,
        prices: PRICE_LIST,
        leash: read('leash.json', null),
        spent24hXlm: fromStroops(spentInWindow(spend)),
        killSwitchOn: existsSync(join(stateDir, 'KILL')),
        events: events.all(),
      });
    }

    const route = matchPaidRoute(url);
    if (!route) return json(res, 404, { error: 'not_found', prices: PRICE_LIST });
    const endpoint = url.pathname + url.search;

    // Validate the goods exist BEFORE charging for them.
    if (route.address !== undefined && route.kind !== 'network' && route.kind !== 'orderbook') {
      if (!route.address || !StrKey.isValidEd25519PublicKey(route.address)) {
        return json(res, 400, { error: 'invalid_stellar_address' });
      }
      if (!(await accountExists(route.address, horizonOpts))) {
        return json(res, 404, { error: 'account_not_found_on_testnet', address: route.address });
      }
    }

    const txHash = req.headers['x-payment-tx'];
    const nonce = req.headers['x-payment-nonce'];

    if (!txHash || !nonce) {
      const record = nonces.issue({ endpoint, amountXlm: route.priceXlm, destination: merchantPublicKey });
      return json(res, 402, {
        error: 'payment_required',
        payment: {
          scheme: 'ledgerleash/1',
          network: 'stellar-testnet',
          asset: 'XLM',
          amountXlm: route.priceXlm,
          destination: merchantPublicKey,
          memo: record.memo,
          nonce: record.nonce,
          endpoint,
          expiresAt: new Date(record.expiresAt).toISOString(),
          howToPay: 'Send a native XLM payment with this exact text memo, then retry ' +
            'with headers X-Payment-Tx: <tx hash> and X-Payment-Nonce: <nonce>.',
        },
      });
    }

    // Proof presented — believe none of it until Horizon agrees.
    const record = nonces.get(nonce);
    if (!record) return json(res, 403, { error: 'unknown_nonce' });
    if (record.redeemedTx) {
      events.append({ type: 'replay_rejected', endpoint, amountXlm: record.amountXlm, txHash,
        reason: 'nonce_already_redeemed',
        detail: 'nonce already redeemed — one payment buys exactly one call' });
      return json(res, 409, { error: 'replay_rejected', detail: 'this payment was already redeemed' });
    }
    if (Date.now() > record.expiresAt) return json(res, 410, { error: 'nonce_expired' });
    if (record.endpoint !== endpoint) {
      return json(res, 403, { error: 'endpoint_mismatch', detail: `nonce was issued for ${record.endpoint}` });
    }

    const verdict = await verifyPayment(txHash, {
      destination: merchantPublicKey, minAmountXlm: record.amountXlm, memo: record.memo,
    }, horizonOpts);
    if (!verdict.ok) {
      events.append({ type: 'payment_rejected', endpoint, amountXlm: record.amountXlm, txHash, reason: verdict.reason });
      return json(res, 403, { error: 'payment_invalid', reason: verdict.reason });
    }

    const data = await serveData(route, horizonOpts);
    if (!nonces.redeem(nonce, txHash)) { // lost a concurrent race
      return json(res, 409, { error: 'replay_rejected' });
    }
    events.append({ type: 'payment', endpoint, amountXlm: verdict.amountXlm, txHash,
      payer: verdict.payer, ledger: verdict.ledger });
    return json(res, 200, {
      data,
      _payment: { txHash, amountXlm: verdict.amountXlm, ledger: verdict.ledger,
        explorer: explorerTx(txHash), verifiedVia: 'horizon-testnet' },
    });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error('server error:', e.message);
      if (!res.headersSent) json(res, 502, { error: 'upstream_error', detail: e.message });
    });
  });

  return {
    server, nonces, events,
    listen(port = 4020) {
      return new Promise((resolve) => {
        server.once('error', (e) => {
          if (e.code === 'EADDRINUSE') server.listen(0, () => resolve(server.address().port));
          else throw e;
        });
        server.listen(port, () => resolve(server.address().port));
      });
    },
    close: () => new Promise((r) => server.close(r)),
  };
}

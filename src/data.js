// The paid goods. Every endpoint serves live data read from Stellar testnet
// Horizon at request time — no fixtures, no lorem. These are demo merchants
// (see README), but the data and the payments are real.

import { horizonGet } from './stellar.js';

// Circle's testnet USDC issuer — the liquid XLM/USDC book on testnet SDEX.
export const TESTNET_USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

export async function networkStats(opts) {
  const [ledgers, fees] = await Promise.all([
    horizonGet('/ledgers?order=desc&limit=1', opts),
    horizonGet('/fee_stats', opts),
  ]);
  const l = ledgers._embedded.records[0];
  return {
    network: 'stellar-testnet',
    latestLedger: l.sequence,
    closedAt: l.closed_at,
    protocolVersion: l.protocol_version,
    successfulTransactions: l.successful_transaction_count,
    failedTransactions: l.failed_transaction_count,
    operations: l.operation_count,
    totalCoinsXlm: l.total_coins,
    baseFeeStroops: l.base_fee_in_stroops,
    feeChargedStroops: { min: fees.fee_charged.min, mode: fees.fee_charged.mode, p90: fees.fee_charged.p90 },
    ledgerCapacityUsage: fees.ledger_capacity_usage,
  };
}

export async function xlmUsdcOrderbook(opts) {
  const q = new URLSearchParams({
    selling_asset_type: 'native',
    buying_asset_type: 'credit_alphanum4',
    buying_asset_code: 'USDC',
    buying_asset_issuer: TESTNET_USDC_ISSUER,
    limit: '5',
  });
  const book = await horizonGet(`/order_book?${q}`, opts);
  const bestBid = book.bids[0] ? Number(book.bids[0].price) : null;
  const bestAsk = book.asks[0] ? Number(book.asks[0].price) : null;
  return {
    pair: 'XLM/USDC',
    venue: 'Stellar testnet SDEX',
    usdcIssuer: TESTNET_USDC_ISSUER,
    bestBid, bestAsk,
    mid: bestBid && bestAsk ? +(((bestBid + bestAsk) / 2).toFixed(7)) : null,
    spreadPct: bestBid && bestAsk ? +(((bestAsk - bestBid) / bestBid * 100).toFixed(3)) : null,
    bids: book.bids.map((b) => ({ price: b.price, amountXlm: b.amount })),
    asks: book.asks.map((a) => ({ price: a.price, amountXlm: a.amount })),
  };
}

export async function accountReport(address, opts) {
  const [acct, payments] = await Promise.all([
    horizonGet(`/accounts/${address}`, opts),
    horizonGet(`/accounts/${address}/payments?order=desc&limit=10`, opts).catch(() => null),
  ]);
  const recent = payments?._embedded?.records ?? [];
  const notes = [];
  if (acct.signers.length > 1) notes.push(`multisig: ${acct.signers.length} signers`);
  else notes.push('single signer');
  if (acct.home_domain) notes.push(`home domain: ${acct.home_domain}`);
  else notes.push('no home domain set (unverified identity)');
  if (acct.flags?.auth_required) notes.push('issuer requires authorization');
  if (acct.flags?.auth_clawback_enabled) notes.push('clawback enabled — issuer can seize issued assets');
  const xlm = Number(acct.balances.find((b) => b.asset_type === 'native')?.balance ?? 0);
  if (xlm < 2) notes.push('low XLM reserve — close to base reserve');
  if (!recent.length) notes.push('no recent payment activity');
  return {
    address,
    xlmBalance: acct.balances.find((b) => b.asset_type === 'native')?.balance ?? '0',
    balances: acct.balances.map((b) => ({
      asset: b.asset_type === 'native' ? 'XLM' : `${b.asset_code}:${b.asset_issuer?.slice(0, 6)}…`,
      balance: b.balance,
    })),
    signers: acct.signers.length,
    thresholds: acct.thresholds,
    subentries: acct.subentry_count,
    homeDomain: acct.home_domain ?? null,
    lastModifiedLedger: acct.last_modified_ledger,
    recentPayments: recent.map((p) => ({
      type: p.type, from: p.from ?? p.funder, to: p.to ?? p.account,
      amount: p.amount ?? p.starting_balance, at: p.created_at,
    })),
    riskNotes: notes,
  };
}

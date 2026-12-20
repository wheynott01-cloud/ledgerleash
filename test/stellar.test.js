import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Keypair, TransactionBuilder, Networks, Operation, Asset, Memo } from '@stellar/stellar-sdk';
import { txHashHex, verifyPayment } from '../src/stellar.js';

test('txHashHex yields a 64-char hex hash, not comma-joined bytes', () => {
  const kp = Keypair.random();
  const tx = new TransactionBuilder(new Account(kp.publicKey(), '1'), {
    fee: '10000', networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.payment({
      destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '0.1',
    }))
    .addMemo(Memo.text('ll:0123456789abcdef0123'))
    .setTimeout(60)
    .build();
  assert.match(txHashHex(tx), /^[0-9a-f]{64}$/);
});

test('verifyPayment rejects malformed hashes without touching the network', async () => {
  let called = false;
  const v = await verifyPayment('138,23,110,89',
    { destination: 'GXXX', minAmountXlm: '0.1', memo: 'll:x' },
    { fetchImpl: async () => { called = true; } });
  assert.deepEqual(v, { ok: false, reason: 'malformed_tx_hash' });
  assert.equal(called, false);
});

/** Offline fixtures only. Run: npx tsx scripts/test-send-preview.ts */
import { address } from 'bitcoinjs-lib';
import {
  extractRecipient,
  parseBtcAmount,
  previewSend,
  sameSendReview,
  type SendDraft,
} from '../src/lib/services/sendPreview.ts';
import type { TaggedUTXO } from '../src/lib/stores/wallet.ts';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function segwit(id: number, prefix = 'bc') {
  return address.toBech32(new Uint8Array(20).fill(id), 0, prefix);
}

function input(id: number, value: number): TaggedUTXO {
  return {
    txid: id.toString(16).padStart(64, '0'),
    vout: 0,
    value,
    address: segwit(id),
    derivationPath: `m/84'/0'/0'/0/${id}`,
    status: { confirmed: true },
  };
}

const small = input(1, 2_000);
const large = input(2, 10_000);
const medium = input(3, 5_000);
const draft: SendDraft = {
  wallet: { network: 'mainnet', isLoading: false, utxos: [small, large, medium] },
  recipient: segwit(4),
  changeAddress: segwit(5),
  amount: '0.00014700',
  feeRate: 2,
};
const { wallet, recipient } = draft;

assert(parseBtcAmount('.00000001') === 1, 'one satoshi');
assert(parseBtcAmount(' 1.00000001 ') === 100_000_001, 'exact BTC conversion');
for (const amount of ['', '0', '-0.01', '0.000000001', '1e-6', '1.1.1', '0.01x', '21000001', 'NaN']) {
  assert(
    !parseBtcAmount(amount) && !previewSend({ ...draft, amount }).review,
    `invalid amount: ${amount}`,
  );
}
for (const text of [recipient, ` BITCOIN:${recipient}?amount=2 `, `${recipient}|3000|500|other`]) {
  assert(extractRecipient(text) === recipient, 'only extract the recipient');
}
for (const bad of ['', recipient.slice(0, -1), segwit(4, 'tb'), 'mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn']) {
  const result = previewSend({ ...draft, recipient: bad });
  assert(result.recipientError && !result.review, `invalid mainnet recipient: ${bad}`);
}
assert(
  previewSend({ ...draft, recipient: '1BoatSLRHtKNngkdXEeobR76b53LETtpyT' }).review,
  'legacy address',
);
const testnet: SendDraft = {
  ...draft,
  wallet: {
    ...wallet,
    network: 'testnet',
    utxos: [{ ...input(6, 20_000), address: segwit(6, 'tb'), derivationPath: "m/84'/1'/0'/0/6" }],
  },
  recipient: segwit(4, 'tb'),
  changeAddress: segwit(5, 'tb'),
};
assert(previewSend(testnet).review?.network === 'testnet', 'testnet recipient');
assert(!previewSend({ ...testnet, recipient }).review, 'mainnet recipient on testnet');
assert(
  !previewSend({ ...draft, changeAddress: testnet.changeAddress }).review,
  'wrong network for change',
);

for (const feeRate of [undefined, 0, -1, NaN, Infinity, Number.MAX_VALUE]) {
  const result = previewSend({ ...draft, feeRate });
  assert(!result.review && !result.maxSats && result.fundingError, 'invalid or unavailable fee');
}
for (const state of [
  { isLoading: true },
  { error: 'offline' },
  { utxos: [] },
  { utxos: [large, large] },
  { utxos: [input(1, 5)] },
  { utxos: [input(1, 20_000.5)] },
  { utxos: [{ ...large, derivationPath: '' }, medium, small] },
]) {
  const result = previewSend({ ...draft, wallet: { ...wallet, ...state } });
  assert(
    !result.review && !result.maxSats && result.fundingError,
    'unavailable or invalid wallet inputs',
  );
}

const { availableSats, maxSats, review } = previewSend(draft);
assert(wallet.utxos[0] === small, 'never reorder the store');
assert(availableSats === 17_000 && maxSats === 16_448, 'use all tagged wallet addresses');
// Two inputs cover the amount + initial fee, but not the recalculated two-input fee.
assert(review && review.inputCount === 3, 'continue selection until inputs also cover the final fee');
assert(review.feeSats === 552 && review.totalSats === 15_252, 'reviewed fee and total');
assert(review.firstInputPath === large.derivationPath, 'first selected input path');
assert(
  review.utxosJson ===
    JSON.stringify(
      [large, medium, small].map((u) => ({
        txid: u.txid,
        vout: u.vout,
        value: u.value,
        derivationPath: u.derivationPath,
        address: u.address,
      })),
    ),
  'exact mobile input fields and order, no status',
);
const max = previewSend({ ...draft, amount: (maxSats / 1e8).toFixed(8) });
assert(max.review?.totalSats === availableSats, 'Max must fund its own fee');
assert(!previewSend({ ...draft, amount: '0.00016449' }).review, 'one sat above Max');
const economical = previewSend({
  ...draft,
  amount: '0.00009720',
  wallet: { ...wallet, utxos: [large, input(9, 1)] },
});
assert(
  economical.maxSats === 9_720 && economical.review?.inputCount === 1,
  'exclude uneconomical input',
);
assert(
  previewSend({ ...draft, feeRate: 1.01, amount: '0.00001' }).review?.feeSats === 142,
  'round fee up',
);

const reordered = previewSend({ ...draft, wallet: { ...wallet, utxos: [medium, small, large] } });
assert(sameSendReview(review, reordered.review), 'equivalent inputs do not invalidate review');
for (const change of [
  { feeRate: 3 },
  { amount: '0.00014701' },
  { recipient: segwit(8) },
  { changeAddress: segwit(9) },
  { wallet: { ...wallet, isLoading: true } },
  { wallet: { ...wallet, utxos: [large, medium, input(7, 2_000)] } },
  { wallet: { ...wallet, utxos: [large, medium, { ...small, vout: 1 }] } },
]) {
  assert(!sameSendReview(review, previewSend({ ...draft, ...change }).review), 'require a fresh review');
}

console.log('Send preview fixtures passed.');

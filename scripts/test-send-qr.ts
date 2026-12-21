/** Offline fixtures only. Run: npx tsx scripts/test-send-qr.ts */
import QRCode from 'qrcode';
import {
  MAX_STATIC_QR_CHARS,
  decodeUrBytesParts,
  sendQrNeedsAnimation,
  urAllSequentialParts,
  urFragmentCount,
  utf8ToUr,
} from '../src/lib/services/sendUr.ts';

/** Same v5 pipe format as encodeSendBitcoinQR, without loading the QR service. */
function encodeSendBitcoinQR(
  toAddress: string,
  amountSats: string,
  feeSats: string,
  spendingHash: string,
  addressType: string,
  derivationPath: string,
  network: string,
  utxosJson: string,
  changeAddress: string,
): string {
  return `${toAddress}|${amountSats}|${feeSats}|${spendingHash}|${addressType}|${derivationPath}|${network}|${utxosJson}|${changeAddress}`;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function makeUtxosJson(count: number): string {
  const utxos = Array.from({ length: count }, (_, i) => ({
    txid: `${i.toString(16).padStart(64, 'a')}`,
    vout: i,
    value: 10000 + i,
    derivation_path: `m/84'/0'/0'/0/${i}`,
    address: `bc1q${i.toString(16).padStart(38, '0')}`,
  }));
  return JSON.stringify(utxos);
}

const smallPayload = encodeSendBitcoinQR(
  'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
  '100000',
  '500',
  'hash',
  'segwit-native',
  "m/84'/0'/0'/0/0",
  'mainnet',
  makeUtxosJson(1),
  'bc1qchange00000000000000000000000000000000',
);

const largePayload = encodeSendBitcoinQR(
  'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
  '250000',
  '1800',
  'spendinghash',
  'segwit-native',
  "m/84'/0'/0'/0/12",
  'mainnet',
  makeUtxosJson(40),
  'bc1qchange11111111111111111111111111111111',
);

assert(smallPayload.length <= MAX_STATIC_QR_CHARS, 'one-input payload stays within the static QR limit');
assert(!sendQrNeedsAnimation(smallPayload), 'one-input payload stays a single QR string');
const staticQr = await QRCode.toDataURL(smallPayload, {
  errorCorrectionLevel: 'M',
  margin: 2,
  width: 360,
});
assert(staticQr.startsWith('data:image'), 'one-input payload renders as one static QR');

assert(largePayload.length > MAX_STATIC_QR_CHARS, 'many-input payload exceeds the static QR limit');
assert(sendQrNeedsAnimation(largePayload), 'many-input payload uses animated UR frames');

const ur = utf8ToUr(largePayload);
assert(ur, 'large payload encodes as ur:bytes');
assert(urFragmentCount(ur) > 1, 'large payload produces more than one UR fragment');

const parts = urAllSequentialParts(ur);
assert(parts.length > 1, 'many-input payload produces more than one ur:bytes part');
assert(parts.every((part) => part.toLowerCase().startsWith('ur:bytes/')), 'each frame is a ur:bytes part');

const decoded = decodeUrBytesParts(parts);
assert(decoded === largePayload, 'UR parts decode back to the same pipe payload');

console.log('Send QR fixtures passed.');

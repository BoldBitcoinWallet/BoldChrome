/**
 * Spec v2 bind + output descriptor checks for the Chrome extension.
 * Run: npx --yes tsx scripts/test-bind-v2.ts
 */
import { createHash } from 'node:crypto';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import {
  parseExtensionResponse,
  isBoldBindResponse,
  parseBoldBindQrPayload,
} from '../src/lib/services/extensionBind.ts';
import {
  descriptorChecksum,
  parseOutputDescriptor,
  looksLikeOutputDescriptor,
  masterFingerprintFromPubKey,
} from '../src/lib/services/outputDescriptor.ts';
import { hdWallet, bip32 } from '../src/lib/services/hdwallet.ts';
import * as bitcoin from 'bitcoinjs-lib';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function sha256Hex(data: string): string {
  return bytesToHex(sha256(utf8ToBytes(data)));
}

function xorBytes(data: Uint8Array, key: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] ^ key[i % key.length];
  return out;
}

function encodeSpecV2(pairingCode: string, pubKey: string): string {
  const payload = hexToBytes(pubKey);
  const cipher = xorBytes(payload, hexToBytes(sha256Hex(pairingCode)));
  const checksum = hexToBytes(sha256Hex(`${pubKey}${pairingCode}`).slice(0, 4));
  const response = new Uint8Array(35);
  response.set(cipher, 0);
  response.set(checksum, 33);
  return Buffer.from(response).toString('base64');
}

function encodeLegacy(pairingCode: string, pubKey: string, chainCode: string): string {
  const payload = hexToBytes(`${pubKey}${chainCode}`);
  const cipher = xorBytes(payload, hexToBytes(sha256Hex(pairingCode)));
  const checksum = hexToBytes(sha256Hex(`${pubKey}${chainCode}${pairingCode}`).slice(0, 4));
  const response = new Uint8Array(67);
  response.set(cipher, 0);
  response.set(checksum, 65);
  return Buffer.from(response).toString('base64');
}

const pairingCode = '123456';
const fixturePub = '02' + 'ab'.repeat(32);
const fixtureChain = 'cd'.repeat(32);

const vectorBody =
  "wpkh([00000000/44h/1h/0h]tpubDC2Q4xJvBca45p45NShqg3brHUNdCRmcEJX1SjzfNMA6HUqBmk7F62dqkUww3VXeHrPGR7e3Eq77Zz1R1Nz5aUU6iaeCw2M8L87muQigLLg/<0;1>/*)";
assert(descriptorChecksum(vectorBody) === 'rgqjtjn0', 'BIP 380 checksum vector mismatch');

const specV2 = encodeSpecV2(pairingCode, fixturePub);
assert(specV2.length === 48, `Spec v2 base64 length ${specV2.length}, expected 48`);
assert(isBoldBindResponse(specV2), 'Spec v2 payload should look like a bind response');
const parsedV2 = parseExtensionResponse(specV2, pairingCode);
assert(parsedV2.valid, 'Spec v2 checksum should validate');
assert(parsedV2.pubKey === fixturePub, 'Spec v2 pubkey mismatch');
assert(parsedV2.chainCode === '', 'Spec v2 must not return chaincode');
assert(parsedV2.spec === 'v2', 'Spec v2 spec tag');

const tampered = Buffer.from(specV2, 'base64');
tampered[34] ^= 0xff;
assert(
  !parseExtensionResponse(tampered.toString('base64'), pairingCode).valid,
  'Tampered Spec v2 checksum must fail closed'
);
assert(!parseExtensionResponse(specV2, '999999').valid, 'Wrong pairing code must fail checksum');

const legacy = encodeLegacy(pairingCode, fixturePub, fixtureChain);
assert(isBoldBindResponse(legacy), 'Legacy payload should look like a bind response');
const parsedLegacy = parseExtensionResponse(legacy, pairingCode);
assert(parsedLegacy.valid, 'Legacy checksum should validate');
assert(parsedLegacy.pubKey === fixturePub, 'Legacy pubkey mismatch');
assert(parsedLegacy.chainCode === fixtureChain, 'Legacy chaincode mismatch');
assert(parsedLegacy.spec === 'legacy', 'Legacy spec tag');
assert(
  !isBoldBindResponse('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'),
  'Bitcoin address must not look like a bind response'
);

const seed = createHash('sha256').update('bold-bind-v2-test').digest();
const root = bip32.fromSeed(seed, bitcoin.networks.bitcoin);
const masterPub = bytesToHex(root.publicKey);
const masterChain = bytesToHex(root.chainCode);
const fingerprint = masterFingerprintFromPubKey(masterPub);
const account = root.derive(84).derive(0).derive(0).neutered();
const accountXpub = account.toBase58();
const body = `wpkh([${fingerprint}/84'/0'/0']${accountXpub}/0/*)`;
const checksum = descriptorChecksum(body);
assert(checksum && checksum.length === 8, 'Failed to checksum fixture descriptor');
const descriptor = `${body}#${checksum}`;
assert(looksLikeOutputDescriptor(descriptor), 'Fixture should look like a descriptor');

const combinedQr = JSON.stringify({
  t: 'boldbind',
  v: 2,
  r: specV2,
  d: { segwitNative: descriptor },
});
const combined = parseBoldBindQrPayload(combinedQr);
assert(combined?.responseBase64 === specV2, 'Combined bind QR should carry Spec v2 ciphertext');
assert(combined?.descriptors[0] === descriptor, 'Combined bind QR should carry the descriptor');
assert(combined?.activeDescriptors[0] === descriptor, 'Active descriptors stay the phone network');
const bothNetworks = parseBoldBindQrPayload(JSON.stringify({
  t: 'boldbind',
  v: 2,
  r: specV2,
  d: { segwitNative: descriptor },
  dn: { segwitNative: 'wpkh([abcd1234/84\'/1\'/0\']tpubTEST/0/*)#checksum' },
}));
assert(bothNetworks?.descriptors.length === 2, 'Bind QR should carry both networks');
assert(bothNetworks?.activeDescriptors.length === 1, 'Phone network stays the active descriptor set');
assert(bothNetworks?.descriptors[1].includes('tpubTEST'), 'Other network rides in dn');
const wrappedCombined = parseBoldBindQrPayload(`prefix ${combinedQr} suffix`);
assert(wrappedCombined?.responseBase64 === specV2, 'Combined bind QR should parse even with scanner wrappers');
const emptyCombined = parseBoldBindQrPayload(JSON.stringify({ t: 'boldbind', v: 2, r: specV2, d: {} }));
assert(emptyCombined?.descriptors.length === 0, 'Combined bind QR without descriptors should parse as incomplete');

const parsedDesc = parseOutputDescriptor(descriptor);
assert(parsedDesc.addressType === 'segwit-native', 'Descriptor address type');
assert(parsedDesc.accountXpub === accountXpub, 'Descriptor xpub');
assert(parsedDesc.fingerprint === fingerprint, 'Descriptor fingerprint');
assert(parsedDesc.network === 'mainnet', 'Descriptor network');

let checksumFailed = false;
try {
  parseOutputDescriptor(`${body}#00000000`);
} catch {
  checksumFailed = true;
}
assert(checksumFailed, 'Bad descriptor checksum must be rejected');

const fromMaster = hdWallet.deriveAddresses(
  { publicKey: masterPub, chainCode: masterChain, network: 'mainnet' },
  'segwit-native',
  1,
  0,
  0
);
const fromXpub = hdWallet.deriveAddresses(
  {
    publicKey: masterPub,
    chainCode: '',
    network: 'mainnet',
    accountXpubs: { 'segwit-native': accountXpub },
  },
  'segwit-native',
  1,
  0,
  0
);
assert(fromMaster[0]?.address, 'Master derivation produced no address');
assert(
  fromMaster[0].address === fromXpub[0].address,
  `Address mismatch: master ${fromMaster[0].address} vs xpub ${fromXpub[0].address}`
);
assert(fromXpub[0].address.startsWith('bc1'), 'Expected native SegWit address');

const changeFromXpub = hdWallet.deriveAddresses(
  {
    publicKey: masterPub,
    chainCode: '',
    network: 'mainnet',
    accountXpubs: { 'segwit-native': accountXpub },
  },
  'segwit-native',
  1,
  0,
  1
);
const changeFromMaster = hdWallet.deriveAddresses(
  { publicKey: masterPub, chainCode: masterChain, network: 'mainnet' },
  'segwit-native',
  1,
  0,
  1
);
assert(
  changeFromMaster[0].address === changeFromXpub[0].address,
  'Change address mismatch between master and account xpub'
);

console.log('Spec v2 bind + descriptor checks passed');
console.log('  bind QR:', specV2);
console.log('  first receive:', fromXpub[0].address);

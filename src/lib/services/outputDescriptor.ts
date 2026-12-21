/**
 * Parse Bold Wallet watch-only output descriptors (BIP 380).
 * Phone export (BBMTLib GetOutputDescriptor):
 *   pkh([fingerprint/44'/coin'/0']xpub/0/*)#checksum
 *   wpkh([fingerprint/84'/coin'/0']xpub/0/*)#checksum
 *   sh(wpkh([fingerprint/49'/coin'/0']xpub/0/*))#checksum
 * Legacy wallets reuse the BIP44 account xpub inside wpkh / sh(wpkh).
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

export type DescriptorAddressType = 'legacy' | 'segwit-nested' | 'segwit-native';

export type ParsedOutputDescriptor = {
  addressType: DescriptorAddressType;
  fingerprint: string;
  originPath: string;
  accountXpub: string;
  network: 'mainnet' | 'testnet';
  checksum: string | null;
  descriptorBody: string;
};

const INPUT_CHARSET =
  "0123456789()[],'/*abcdefgh@:$%{}IJKLMNOPQRSTUVWXYZ&+-.;<=>?!^_|~ijklmnopqrstuvwxyzABCDEFGH`#\"\\ ";
const CHECKSUM_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GENERATOR = [0xf5dee51989n, 0xa9fdca3312n, 0x1bab10e32dn, 0x3706b1677an, 0x644d626ffdn];

function descriptorPolymod(symbols: number[]): bigint {
  let chk = 1n;
  for (const value of symbols) {
    const top = chk >> 35n;
    chk = ((chk & 0x7ffffffffn) << 5n) ^ BigInt(value);
    for (let i = 0; i < 5; i++) {
      if ((top >> BigInt(i)) & 1n) chk ^= GENERATOR[i];
    }
  }
  return chk;
}

function descriptorExpand(body: string): number[] | null {
  const groups: number[] = [];
  const symbols: number[] = [];
  for (const ch of body) {
    const v = INPUT_CHARSET.indexOf(ch);
    if (v === -1) return null;
    symbols.push(v & 31);
    groups.push(v >> 5);
    if (groups.length === 3) {
      symbols.push(groups[0] * 9 + groups[1] * 3 + groups[2]);
      groups.length = 0;
    }
  }
  if (groups.length === 1) symbols.push(groups[0]);
  else if (groups.length === 2) symbols.push(groups[0] * 3 + groups[1]);
  return symbols;
}

export function descriptorChecksum(body: string): string | null {
  const symbols = descriptorExpand(body);
  if (!symbols) return null;
  const poly = descriptorPolymod(symbols.concat([0, 0, 0, 0, 0, 0, 0, 0])) ^ 1n;
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += CHECKSUM_CHARSET[Number((poly >> BigInt(5 * (7 - i))) & 31n)];
  }
  return out;
}

export function looksLikeOutputDescriptor(qrText: string): boolean {
  const s = qrText.trim();
  return /^(pkh|wpkh|sh\(wpkh\))\(/i.test(s);
}

function hash160Hex(pubkeyHex: string): string {
  const bytes = hexToBytes(pubkeyHex);
  return bytesToHex(ripemd160(sha256(bytes)));
}

export function masterFingerprintFromPubKey(pubKeyHex: string): string {
  return hash160Hex(pubKeyHex).slice(0, 8);
}

function detectAddressType(body: string): DescriptorAddressType | null {
  if (body.startsWith('sh(wpkh(') && body.endsWith('))')) return 'segwit-nested';
  if (body.startsWith('wpkh(') && body.endsWith(')')) return 'segwit-native';
  if (body.startsWith('pkh(') && body.endsWith(')')) return 'legacy';
  return null;
}

const XPUB_RE = /((?:xpub|tpub)[1-9A-HJ-NP-Za-km-z]{100,120})/;
const ORIGIN_RE = /\[([0-9a-fA-F]{8})(\/[^\]]+)\]/;

export function parseOutputDescriptor(raw: string): ParsedOutputDescriptor {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Empty output descriptor');
  }

  let body = trimmed;
  let checksum: string | null = null;
  const hashIdx = trimmed.lastIndexOf('#');
  if (hashIdx !== -1) {
    body = trimmed.slice(0, hashIdx);
    checksum = trimmed.slice(hashIdx + 1);
    const expected = descriptorChecksum(body);
    if (!expected || checksum !== expected) {
      throw new Error('Output descriptor checksum mismatch');
    }
  }

  const addressType = detectAddressType(body);
  if (!addressType) {
    throw new Error('Unsupported output descriptor script');
  }

  const origin = body.match(ORIGIN_RE);
  if (!origin) {
    throw new Error('Output descriptor is missing key origin');
  }

  const xpubMatch = body.match(XPUB_RE);
  if (!xpubMatch) {
    throw new Error('Output descriptor is missing an account xpub');
  }

  if (!/\/0\/\*/.test(body) && !/\/\*/.test(body)) {
    throw new Error('Output descriptor is missing a receive path');
  }

  const accountXpub = xpubMatch[1];
  const network = accountXpub.startsWith('tpub') ? 'testnet' : 'mainnet';

  return {
    addressType,
    fingerprint: origin[1].toLowerCase(),
    originPath: origin[2],
    accountXpub,
    network,
    checksum,
    descriptorBody: body,
  };
}

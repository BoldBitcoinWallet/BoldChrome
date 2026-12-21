/**
 * HD Wallet Service
 * Handles BIP32/BIP44/BIP84 address derivation from extended public key
 */

import * as bitcoin from 'bitcoinjs-lib';
import { Point, getPublicKey, sign as ecdsaSign, verify as ecdsaVerify, schnorr, etc, hashes } from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
import BIP32Factory, { type BIP32Interface } from 'bip32';

// Set up sync hashes for @noble/secp256k1
hashes.sha256 = (msg: Uint8Array) => sha256(msg);
hashes.hmacSha256 = (key: Uint8Array, msg: Uint8Array) => hmac(sha256, key, msg);

// Utility: convert hex string to Uint8Array (browser-friendly substitute for Buffer.from(hex, 'hex'))
function hexToU8(hex: string): Uint8Array {
  const clean = (hex || '').replace(/^0x/, '').replace(/\s+/g, '');
  const len = Math.ceil(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    const byte = clean.substr(i * 2, 2);
    out[i] = parseInt(byte || '00', 16);
  }
  return out;
}

// Modular exponentiation helper
function powMod(base: bigint, exp: bigint, mod: bigint): bigint {
  if (exp === 0n) return 1n;
  let result = 1n;
  base = etc.mod(base, mod);
  while (exp > 0n) {
    if (exp % 2n === 1n) {
      result = etc.mod(result * base, mod);
    }
    exp = exp / 2n;
    base = etc.mod(base * base, mod);
  }
  return result;
}

// Adapter for @noble/secp256k1 to work with bitcoinjs-lib
const ecc = {
  isPoint: (p: Uint8Array): boolean => {
    try {
      Point.fromBytes(p);
      return true;
    } catch {
      return false;
    }
  },
  isPrivate: (d: Uint8Array): boolean => {
    if (d.length !== 32) return false;
    const scalar = etc.bytesToNumberBE(d);
    return scalar > 0n && scalar < Point.CURVE().n;
  },
  isXOnlyPoint: (p: Uint8Array): boolean => {
    if (p.length !== 32) return false;
    try {
      const px = etc.bytesToNumberBE(p);
      const CURVE = Point.CURVE();
      if (px === 0n || px >= CURVE.p) return false;
      
      // Check if point can be constructed (x is on curve)
      const y2 = etc.mod(px ** 3n + CURVE.b, CURVE.p); // secp256k1: a=0, so x³+b
      
      // For secp256k1, p ≡ 3 (mod 4), so we can use formula y = y2^((p+1)/4) mod p
      const y = powMod(y2, (CURVE.p + 1n) / 4n, CURVE.p);
      
      // Verify that y² = y2 (mod p)
      return etc.mod(y ** 2n, CURVE.p) === y2;
    } catch {
      return false;
    }
  },
  pointFromScalar: (d: Uint8Array, compressed?: boolean): Uint8Array | null => {
    try {
      return getPublicKey(d, compressed !== false);
    } catch {
      return null;
    }
  },
  pointAddScalar: (p: Uint8Array, tweak: Uint8Array, compressed?: boolean): Uint8Array | null => {
    try {
      const point = Point.fromBytes(p);
      const tweakPoint = Point.BASE.multiply(etc.bytesToNumberBE(tweak));
      const added = point.add(tweakPoint);
      return added.toBytes(compressed !== false);
    } catch {
      return null;
    }
  },
  pointMultiply: (p: Uint8Array, tweak: Uint8Array, compressed?: boolean): Uint8Array | null => {
    try {
      const point = Point.fromBytes(p);
      const scalar = etc.bytesToNumberBE(tweak);
      const multiplied = point.multiply(scalar);
      return multiplied.toBytes(compressed !== false);
    } catch {
      return null;
    }
  },
  xOnlyPointAddTweak: (p: Uint8Array, tweak: Uint8Array): { parity: 0 | 1; xOnlyPubkey: Uint8Array } | null => {
    try {
      const px = etc.bytesToNumberBE(p);
      const CURVE = Point.CURVE();
      
      // Compute y from x (secp256k1: a=0)
      const y2 = etc.mod(px ** 3n + CURVE.b, CURVE.p);
      let y = powMod(y2, (CURVE.p + 1n) / 4n, CURVE.p);
      
      // Use even y (parity 0)
      if (y % 2n !== 0n) {
        y = CURVE.p - y;
      }
      
      const point = Point.fromAffine({ x: px, y });
      const tweakPoint = Point.BASE.multiply(etc.bytesToNumberBE(tweak));
      const added = point.add(tweakPoint);
      
      if (added.equals(Point.ZERO)) return null;
      
      const affine = added.toAffine();
      const parity = (affine.y % 2n === 0n ? 0 : 1) as 0 | 1;
      
      // Ensure 32-byte x coordinate with proper padding
      const xBytes = etc.numberToBytesBE(affine.x);
      let xOnlyPubkey: Uint8Array;
      if (xBytes.length === 32) {
        xOnlyPubkey = xBytes;
      } else if (xBytes.length < 32) {
        xOnlyPubkey = new Uint8Array(32);
        xOnlyPubkey.set(xBytes, 32 - xBytes.length);
      } else {
        xOnlyPubkey = xBytes.slice(-32);
      }
      
      return {
        parity,
        xOnlyPubkey
      };
    } catch {
      return null;
    }
  },
  privateAdd: (d: Uint8Array, tweak: Uint8Array): Uint8Array | null => {
    try {
      const CURVE = Point.CURVE();
      const dNum = etc.bytesToNumberBE(d);
      const tweakNum = etc.bytesToNumberBE(tweak);
      const result = etc.mod(dNum + tweakNum, CURVE.n);
      const resultBytes = etc.numberToBytesBE(result);
      // Ensure 32-byte return value
      if (resultBytes.length === 32) return resultBytes;
      if (resultBytes.length > 32) return resultBytes.slice(-32);
      const padded = new Uint8Array(32);
      padded.set(resultBytes, 32 - resultBytes.length);
      return padded;
    } catch {
      return null;
    }
  },
  privateNegate: (d: Uint8Array): Uint8Array => {
    const CURVE = Point.CURVE();
    const dNum = etc.bytesToNumberBE(d);
    const result = etc.mod(CURVE.n - dNum, CURVE.n);
    const resultBytes = etc.numberToBytesBE(result);
    // Ensure 32-byte return value
    if (resultBytes.length === 32) return resultBytes;
    if (resultBytes.length > 32) return resultBytes.slice(-32);
    const padded = new Uint8Array(32);
    padded.set(resultBytes, 32 - resultBytes.length);
    return padded;
  },
  sign: (h: Uint8Array, d: Uint8Array, e?: Uint8Array): Uint8Array => {
    return ecdsaSign(h, d, { prehash: false, extraEntropy: e });
  },
  signSchnorr: (h: Uint8Array, d: Uint8Array, e?: Uint8Array): Uint8Array => {
    return schnorr.sign(h, d, e);
  },
  verify: (h: Uint8Array, Q: Uint8Array, signature: Uint8Array, strict?: boolean): boolean => {
    try {
      return ecdsaVerify(signature, h, Q, { prehash: false, lowS: strict });
    } catch {
      return false;
    }
  },
  verifySchnorr: (h: Uint8Array, Q: Uint8Array, signature: Uint8Array): boolean => {
    try {
      // Extract x-only pubkey based on input format
      let xOnly: Uint8Array;
      if (Q.length === 32) {
        xOnly = Q; // Already x-only
      } else if (Q.length === 33) {
        xOnly = Q.slice(1); // Compressed: skip prefix byte
      } else if (Q.length === 65) {
        xOnly = Q.slice(1, 33); // Uncompressed: take x coordinate
      } else {
        return false;
      }
      return schnorr.verify(signature, h, xOnly);
    } catch {
      return false;
    }
  },
};

// Lazy initialization
let eccInitialized = false;
function ensureEccInitialized() {
  if (eccInitialized) return;
  console.log('[ECC] Initializing ecc library...');
  console.log('[ECC] Testing ecc methods:');
  try {
    // Test key methods before validation
    const testPriv = new Uint8Array(32).fill(1);
    testPriv[31] = 1; // Valid private key
    const testPub = ecc.pointFromScalar(testPriv, true);
    console.log('[ECC] pointFromScalar:', testPub?.length, 'bytes');
    const testAdd = ecc.privateAdd(testPriv, testPriv);
    console.log('[ECC] privateAdd:', testAdd?.length, 'bytes');
    const testNeg = ecc.privateNegate(testPriv);
    console.log('[ECC] privateNegate:', testNeg?.length, 'bytes');
    
    bitcoin.initEccLib(ecc);
    console.log('[ECC] ✓ ecc library initialized successfully');
    eccInitialized = true;
  } catch (error) {
    console.error('[ECC] ✗ Failed to initialize ecc library:', error);
    console.error('[ECC] Error details:', error instanceof Error ? error.stack : error);
    throw new Error(`ecc library initialization failed: ${error}`);
  }
}

// Initialize on first module load
ensureEccInitialized();

// Create BIP32 factory
export const bip32 = BIP32Factory(ecc);

export interface DerivedAddress {
  address: string;
  path: string;
  index: number;
  type: 'legacy' | 'segwit-nested' | 'segwit-native';
  chain?: 'receive' | 'change';
}

export interface HdState {
  externalIndex: number;
  changeIndex: number;
  maxUsedExternal: number;
  discoveryDone: boolean;
  discoveryLastAt: number;
  addressType: 'segwit-native' | 'segwit-nested' | 'legacy';
}

export const GAP_LIMIT = 5;

export type AddressType = 'legacy' | 'segwit-nested' | 'segwit-native';

export type AccountXpubs = Partial<Record<AddressType, string>>;

export interface HDWalletConfig {
  publicKey: string; // Master compressed public key (hex) for legacy binds
  chainCode: string; // Master chain code in hex for legacy binds
  network: 'mainnet' | 'testnet';
  /** Account-level xpubs imported from watch-only output descriptors (Spec v2). */
  accountXpubs?: AccountXpubs;
}

class HDWalletService {
  /**
   * True when this config can derive the requested address type.
   */
  canDerive(config: HDWalletConfig, addressType: AddressType): boolean {
    if (config.accountXpubs?.[addressType]) return true;
    return !!(config.publicKey && config.chainCode);
  }

  /**
   * Account node for an address type.
   * Spec v2: imported account xpub from the phone descriptor.
   * Legacy bind: master pubKey + chainCode, then m/bip/coin/0 (non-hardened).
   */
  private getAccountNode(
    config: HDWalletConfig,
    addressType: AddressType,
    network: bitcoin.Network
  ): BIP32Interface {
    const accountXpub = config.accountXpubs?.[addressType];
    if (accountXpub) {
      return bip32.fromBase58(accountXpub, network);
    }
    if (!config.publicKey || !config.chainCode) {
      throw new Error(
        `Missing watch-only material for ${addressType}. Scan the matching output descriptor from the Bold app.`
      );
    }
    const pubKeyBuffer = hexToU8(config.publicKey);
    const chainCodeBuffer = hexToU8(config.chainCode);
    const root = bip32.fromPublicKey(pubKeyBuffer, chainCodeBuffer, network);
    const coinType = config.network === 'testnet' ? 1 : 0;
    const { bipPath } = this.getBipPathAndVersion(addressType);
    return root.derive(bipPath).derive(coinType).derive(0);
  }

  /**
   * Derive addresses from master public key + chain code, or from an imported account xpub.
   * Aligned with BoldWallet app (BBMTLib GetOutputDescriptor):
   * - Master (pubKey + chainCode) -> account level m/bipPath/coinType/0 (non-hardened)
   * - Then receive addresses at /0/0, /0/1, ...
   * bipPath: 44 (legacy), 49 (segwit-nested), 84 (segwit-native); coinType: 0 = mainnet, 1 = testnet.
   */
  deriveAddresses(
    config: HDWalletConfig,
    addressType: 'legacy' | 'segwit-nested' | 'segwit-native',
    count: number = 20,
    startIndex: number = 0,
    chain: 0 | 1 = 0
  ): DerivedAddress[] {
    const network = config.network === 'mainnet'
      ? bitcoin.networks.bitcoin
      : bitcoin.networks.testnet;
    const { bipPath } = this.getBipPathAndVersion(addressType);
    const basePath = `m/${bipPath}'/${config.network === 'testnet' ? 1 : 0}'/0'`;
    const chainLabel: 'receive' | 'change' = chain === 0 ? 'receive' : 'change';

    const addresses: DerivedAddress[] = [];

    try {
      const accountNode = this.getAccountNode(config, addressType, network);

      for (let i = startIndex; i < startIndex + count; i++) {
        const child = accountNode.derive(chain).derive(i);
        const address = this.getAddress(child, addressType, network);
        addresses.push({
          address,
          path: `${basePath}/${chain}/${i}`,
          index: i,
          type: addressType,
          chain: chainLabel
        });
      }
    } catch (error) {
      console.error('[HD Wallet] Derivation error:', error);
      throw new Error(`Failed to derive addresses: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }

    return addresses;
  }

  /**
   * BIP path (non-hardened from master) and path label for address type.
   */
  private getBipPathAndVersion(
    addressType: 'legacy' | 'segwit-nested' | 'segwit-native'
  ): { bipPath: number } {
    switch (addressType) {
      case 'legacy':
        return { bipPath: 44 };
      case 'segwit-nested':
        return { bipPath: 49 };
      case 'segwit-native':
        return { bipPath: 84 };
    }
  }

  /**
   * Derive a single address at specific index
   */
  deriveAddress(
    config: HDWalletConfig,
    addressType: 'legacy' | 'segwit-nested' | 'segwit-native',
    index: number
  ): DerivedAddress {
    const addresses = this.deriveAddresses(config, addressType, 1, index);
    return addresses[0];
  }

  /**
   * Generate address from BIP32 node based on type
   */
  private getAddress(
    node: BIP32Interface,
    addressType: 'legacy' | 'segwit-nested' | 'segwit-native',
    network: bitcoin.Network
  ): string {
    const pubkey = node.publicKey;

    switch (addressType) {
      case 'legacy': {
        // P2PKH (1...)
        const { address } = bitcoin.payments.p2pkh({ pubkey, network });
        if (!address) throw new Error('Failed to generate legacy address');
        return address;
      }
      
      case 'segwit-nested': {
        // P2SH-P2WPKH (3...)
        const { address } = bitcoin.payments.p2sh({
          redeem: bitcoin.payments.p2wpkh({ pubkey, network }),
          network
        });
        if (!address) throw new Error('Failed to generate nested segwit address');
        return address;
      }
      
      case 'segwit-native': {
        // P2WPKH (bc1...)
        const { address } = bitcoin.payments.p2wpkh({ pubkey, network });
        if (!address) throw new Error('Failed to generate native segwit address');
        return address;
      }
    }
  }

  /**
   * Derive multiple address types at once
   */
  deriveAllTypes(
    config: HDWalletConfig,
    countPerType: number = 5
  ): {
    legacy: DerivedAddress[];
    segwitNested: DerivedAddress[];
    segwitNative: DerivedAddress[];
  } {
    const deriveIfPossible = (addressType: AddressType): DerivedAddress[] => {
      if (!this.canDerive(config, addressType)) return [];
      return this.deriveAddresses(config, addressType, countPerType);
    };
    return {
      legacy: deriveIfPossible('legacy'),
      segwitNested: deriveIfPossible('segwit-nested'),
      segwitNative: deriveIfPossible('segwit-native')
    };
  }

  /**
   * Derive all HD addresses for a given address type up to the known indexes.
   * Returns both receive (0..externalEnd) and change (0..changeEnd) addresses.
   */
  deriveHdAddresses(
    config: HDWalletConfig,
    addressType: 'legacy' | 'segwit-nested' | 'segwit-native',
    externalEnd: number,
    changeEnd: number
  ): DerivedAddress[] {
    const receive = this.deriveAddresses(config, addressType, externalEnd + 1, 0, 0);
    const change = changeEnd >= 0
      ? this.deriveAddresses(config, addressType, changeEnd + 1, 0, 1)
      : [];
    return [...receive, ...change];
  }

  /**
   * Gap-limit discovery: scan the blockchain to find all used addresses.
   * Returns discovered indexes. Matches mobile's discoverHdIndexesForNetwork.
   */
  async discoverIndexes(
    config: HDWalletConfig,
    addressType: 'legacy' | 'segwit-nested' | 'segwit-native',
    getAddressStats: (address: string) => Promise<{ tx_count: number }>,
    onProgress?: (chain: 'receive' | 'change', index: number) => void
  ): Promise<{ maxUsedExternal: number; externalNext: number; changeNext: number }> {
    let maxUsedExternal = -1;
    let maxUsedChange = -1;

    // External (receive) chain
    let consecutiveUnused = 0;
    for (let i = 0; consecutiveUnused < GAP_LIMIT; i++) {
      const [addr] = this.deriveAddresses(config, addressType, 1, i, 0);
      onProgress?.('receive', i);
      const stats = await getAddressStats(addr.address);
      if (stats.tx_count > 0) {
        maxUsedExternal = i;
        consecutiveUnused = 0;
      } else {
        consecutiveUnused++;
      }
    }

    // Internal (change) chain
    consecutiveUnused = 0;
    for (let i = 0; consecutiveUnused < GAP_LIMIT; i++) {
      const [addr] = this.deriveAddresses(config, addressType, 1, i, 1);
      onProgress?.('change', i);
      const stats = await getAddressStats(addr.address);
      if (stats.tx_count > 0) {
        maxUsedChange = i;
        consecutiveUnused = 0;
      } else {
        consecutiveUnused++;
      }
    }

    return {
      maxUsedExternal,
      externalNext: Math.max(0, maxUsedExternal + 1),
      changeNext: Math.max(0, maxUsedChange + 1),
    };
  }
}

export const hdWallet = new HDWalletService();

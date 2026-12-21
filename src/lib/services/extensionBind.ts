/**
 * Extension-side Bold bind parsing (swimlanes.io spec).
 * Aligned with mobile app: utils/extensionBind.ts (BoldWallet).
 *
 * Spec v2 (current phones): mobile response QR is base64, 35 bytes.
 * - cipher = response[0:33], checksum = response[33:35]
 * - pairing_key = sha256(pairing_code)
 * - payload = cipher XOR pairing_key
 * - pub_key = payload_hex[0:66]
 * - valid = (sha256(pub_key+pairing_code)[0:4] === checksum)
 * Master chaincode is not included.
 *
 * Legacy phones: base64, 67 bytes.
 * - cipher = response[0:65], checksum = response[65:67]
 * - pub_key = payload_hex[0:66], chain_code = payload_hex[66:130]
 * - valid = (sha256(pub_key+chain_code+pairing_code)[0:4] === checksum)
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';

const SPEC_V2_RESPONSE_BYTES_LEN = 35;
const SPEC_V2_CIPHER_BYTES_LEN = 33;
const SPEC_V2_PAYLOAD_HEX_LEN = 66;

const LEGACY_RESPONSE_BYTES_LEN = 67;
const LEGACY_CIPHER_BYTES_LEN = 65;
const LEGACY_PAYLOAD_HEX_LEN = 130;

function sha256Hex(data: string): string {
  return bytesToHex(sha256(utf8ToBytes(data)));
}

/** XOR two byte arrays (key repeated if shorter). */
function xorBytes(data: Uint8Array, key: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    out[i] = data[i] ^ key[i % key.length];
  }
  return out;
}

/** Base64 decode to Uint8Array (browser-safe). */
function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function checksumMatches(expected: Uint8Array, actual: Uint8Array): boolean {
  return expected.length === actual.length && expected.every((b, i) => b === actual[i]);
}

export type ParseExtensionResponseResult = {
  pubKey: string;
  chainCode: string;
  valid: boolean;
  spec: 'v2' | 'legacy';
};

function parseSpecV2(
  responseBytes: Uint8Array,
  pairingCode: string
): ParseExtensionResponseResult {
  const cipherBytes = responseBytes.subarray(0, SPEC_V2_CIPHER_BYTES_LEN);
  const checksumBytes = responseBytes.subarray(
    SPEC_V2_CIPHER_BYTES_LEN,
    SPEC_V2_RESPONSE_BYTES_LEN
  );

  const pairingKeyBytes = hexToBytes(sha256Hex(pairingCode));
  const payloadHex = bytesToHex(xorBytes(cipherBytes, pairingKeyBytes));
  if (payloadHex.length !== SPEC_V2_PAYLOAD_HEX_LEN) {
    throw new Error(
      `Invalid payload hex length: expected ${SPEC_V2_PAYLOAD_HEX_LEN}, got ${payloadHex.length}`
    );
  }

  const pubKey = payloadHex.slice(0, 66);
  const expectedChecksumBytes = hexToBytes(sha256Hex(`${pubKey}${pairingCode}`).slice(0, 4));
  return {
    pubKey,
    chainCode: '',
    valid: checksumMatches(expectedChecksumBytes, checksumBytes),
    spec: 'v2',
  };
}

function parseLegacy(
  responseBytes: Uint8Array,
  pairingCode: string
): ParseExtensionResponseResult {
  const cipherBytes = responseBytes.subarray(0, LEGACY_CIPHER_BYTES_LEN);
  const checksumBytes = responseBytes.subarray(
    LEGACY_CIPHER_BYTES_LEN,
    LEGACY_RESPONSE_BYTES_LEN
  );

  const pairingKeyBytes = hexToBytes(sha256Hex(pairingCode));
  const payloadHex = bytesToHex(xorBytes(cipherBytes, pairingKeyBytes));
  if (payloadHex.length !== LEGACY_PAYLOAD_HEX_LEN) {
    throw new Error(
      `Invalid payload hex length: expected ${LEGACY_PAYLOAD_HEX_LEN}, got ${payloadHex.length}`
    );
  }

  const pubKey = payloadHex.slice(0, 66);
  const chainCode = payloadHex.slice(66, 130);
  const expectedChecksumBytes = hexToBytes(
    sha256Hex(`${pubKey}${chainCode}${pairingCode}`).slice(0, 4)
  );
  return {
    pubKey,
    chainCode,
    valid: checksumMatches(expectedChecksumBytes, checksumBytes),
    spec: 'legacy',
  };
}

/**
 * Parse the mobile response QR. Accepts Spec v2 (35 bytes) and legacy (67 bytes).
 */
export function parseExtensionResponse(
  responseBase64: string,
  pairingCode: string
): ParseExtensionResponseResult {
  const responseBytes = base64ToBytes(responseBase64.trim());
  if (responseBytes.length === SPEC_V2_RESPONSE_BYTES_LEN) {
    return parseSpecV2(responseBytes, pairingCode);
  }
  if (responseBytes.length === LEGACY_RESPONSE_BYTES_LEN) {
    return parseLegacy(responseBytes, pairingCode);
  }
  throw new Error(
    `Invalid response length: expected ${SPEC_V2_RESPONSE_BYTES_LEN} or ${LEGACY_RESPONSE_BYTES_LEN} bytes, got ${responseBytes.length}`
  );
}

/**
 * Returns true if the scanned string looks like a Bold bind response
 * (base64 decoding to 35 Spec v2 bytes or 67 legacy bytes).
 */
export function isBoldBindResponse(qrText: string): boolean {
  const s = qrText.trim();
  // Spec v2 is 48 base64 chars; legacy is 92. Keep a small pad around both.
  if (s.length < 44 || s.length > 200) return false;
  if (!/^[A-Za-z0-9+/=_-]+$/.test(s)) return false;
  try {
    const bytes = base64ToBytes(s);
    return (
      bytes.length === SPEC_V2_RESPONSE_BYTES_LEN ||
      bytes.length === LEGACY_RESPONSE_BYTES_LEN
    );
  } catch {
    return false;
  }
}

export type BoldBindQrPayload = {
  responseBase64: string;
  /** Current network first, then the other network when the phone included it. */
  descriptors: string[];
  /** Descriptors from `d`: the network the phone was on while binding. */
  activeDescriptors: string[];
};

type BindDescriptorBag = {
  legacy?: string;
  segwitNative?: string;
  segwitCompatible?: string;
};

function descriptorValues(bag: BindDescriptorBag | undefined): string[] {
  return [bag?.segwitNative, bag?.segwitCompatible, bag?.legacy].filter(
    (item): item is string => typeof item === 'string' && item.trim().length > 0,
  );
}

/**
 * Combined Spec v2 bind QR:
 * { t:'boldbind', v:2, r, d:{...current network}, dn?:{...other network} }.
 * One scan back from the phone carries bind proof plus both networks.
 * Older extensions ignore `dn` and still import `d`.
 */
export function parseBoldBindQrPayload(qrText: string): BoldBindQrPayload | null {
  let s = qrText.trim();
  if (!s.startsWith('{')) {
    const firstBrace = s.indexOf('{');
    const lastBrace = s.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace <= firstBrace) return null;
    s = s.slice(firstBrace, lastBrace + 1);
  }
  try {
    const parsed = JSON.parse(s) as {
      t?: string;
      v?: number | string;
      r?: string;
      d?: BindDescriptorBag;
      dn?: BindDescriptorBag;
    };
    if (parsed?.t !== 'boldbind' || Number(parsed?.v) !== 2 || typeof parsed.r !== 'string') {
      return null;
    }
    const activeDescriptors = descriptorValues(parsed.d);
    const otherDescriptors = descriptorValues(parsed.dn);
    return {
      responseBase64: parsed.r,
      descriptors: [...activeDescriptors, ...otherDescriptors],
      activeDescriptors,
    };
  } catch {
    return null;
  }
}

const BOLD_BIND_PAIRING_CODE_KEY = 'boldBindPairingCode';

export function getBoldBindPairingCodeStorageKey(): string {
  return BOLD_BIND_PAIRING_CODE_KEY;
}

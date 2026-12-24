/**
 * BC-UR helpers for large extension send payloads.
 * Matches the phone: static QR at or under 1800 characters, otherwise animated ur:bytes.
 */
import './bufferPolyfill';
import { Buffer } from './bufferPolyfill';
import { UR, URDecoder, UREncoder } from '@ngraveio/bc-ur';

export const MAX_STATIC_QR_CHARS = 1800;
export const UR_BYTES_FRAGMENT_SIZE = 200;
export const UR_FRAME_INTERVAL_MS = 250;
export const UR_BYTES_TYPE = 'bytes';

export function utf8ToUr(payload: string): UR | null {
  try {
    if (!payload) return null;
    return UR.fromBuffer(Buffer.from(payload, 'utf8'));
  } catch {
    return null;
  }
}

export function urFragmentCount(
  ur: UR,
  maxFragmentLen: number = UR_BYTES_FRAGMENT_SIZE,
): number {
  try {
    return new UREncoder(ur, maxFragmentLen).fragmentsLength || 1;
  } catch {
    return 1;
  }
}

export function createUrEncoder(
  ur: UR,
  maxFragmentLen: number = UR_BYTES_FRAGMENT_SIZE,
): UREncoder {
  return new UREncoder(ur, maxFragmentLen);
}

/** After one sequential pass plus one mix pass, rewind so missed fragments get another chance. */
export function urFountainWrapAfter(seqLen: number): number {
  return Math.max(2, Math.max(0, seqLen) * 2);
}

export function urAllSequentialParts(
  ur: UR,
  maxFragmentLen: number = UR_BYTES_FRAGMENT_SIZE,
): string[] {
  const n = urFragmentCount(ur, maxFragmentLen);
  const encoder = createUrEncoder(ur, maxFragmentLen);
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    parts.push(encoder.nextPart());
  }
  return parts;
}

export function decodeUrBytesParts(parts: string[]): string | null {
  const decoder = new URDecoder();
  for (const part of parts) {
    decoder.receivePart(part);
    if (decoder.isComplete()) break;
  }
  if (!decoder.isSuccess()) return null;
  const ur = decoder.resultUR();
  if (!ur || ur.type !== UR_BYTES_TYPE) return null;
  const decoded: unknown = ur.decodeCBOR();
  if (Buffer.isBuffer(decoded)) return decoded.toString('utf8');
  if (decoded instanceof Uint8Array) return Buffer.from(decoded).toString('utf8');
  return null;
}

export function sendQrNeedsAnimation(payload: string): boolean {
  return payload.length > MAX_STATIC_QR_CHARS;
}

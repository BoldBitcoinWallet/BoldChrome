import { Buffer } from 'buffer';

const globalWithBuffer = globalThis as typeof globalThis & { Buffer?: typeof Buffer };

if (typeof globalWithBuffer.Buffer === 'undefined') {
  globalWithBuffer.Buffer = Buffer;
}

export { Buffer };

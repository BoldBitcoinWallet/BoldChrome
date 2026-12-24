/** Offline balance-cache keying checks: paint last balance only for its own wallet shape. */
import {
  parseSavedBalance,
  saveBalanceCache,
  loadBalanceCache,
  clearBalanceCache,
} from '../src/lib/services/balanceCache.ts';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const stored: Record<string, unknown> = {};
Object.assign(globalThis, {
  chrome: {
    storage: {
      local: {
        get(keys: string[], done: (items: typeof stored) => void) {
          const out: typeof stored = {};
          for (const key of keys) out[key] = stored[key];
          done(out);
        },
        set(items: typeof stored, done: () => void) {
          Object.assign(stored, items);
          done();
        },
        remove(keys: string[], done: () => void) {
          for (const key of keys) delete stored[key];
          done();
        },
      },
    },
  },
});

const addresses = ['bc1qbbb', 'bc1qaaa'];
await saveBalanceCache('mainnet', {
  addressType: 'segwit-native',
  addresses,
  btc: '0.01250000',
  usd: '1095.68',
  savedAt: 1234,
});

const hit = await loadBalanceCache('mainnet', 'segwit-native', ['bc1qaaa', 'bc1qbbb']);
assert(hit?.btc === '0.01250000' && hit?.savedAt === 1234, 'exact address set hydrates');
assert(
  (await loadBalanceCache('mainnet', 'legacy', addresses)) === null,
  'other address type must not hydrate',
);
assert(
  (await loadBalanceCache('mainnet', 'segwit-native', ['bc1qaaa'])) === null,
  'grown or shrunk address set must not hydrate',
);
assert(
  (await loadBalanceCache('testnet', 'segwit-native', addresses)) === null,
  'other network must not hydrate',
);
assert(
  parseSavedBalance('{"btc":"-1","usd":"0","addressType":"segwit-native","addresses":["bc1qaaa","bc1qbbb"]}', 'segwit-native', addresses) === null,
  'negative amounts are rejected',
);
assert(parseSavedBalance('not json', 'segwit-native', addresses) === null, 'corrupt cache is ignored');

await clearBalanceCache();
assert(
  (await loadBalanceCache('mainnet', 'segwit-native', addresses)) === null,
  'cleared cache stays cleared',
);

console.log('Balance cache fixtures passed.');

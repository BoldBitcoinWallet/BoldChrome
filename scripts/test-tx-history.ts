/** Offline activity-list paging. Run: npx tsx scripts/test-tx-history.ts */
import {
  TX_HISTORY_CAP,
  TX_PAGE_SIZE,
  cursorAfterPage,
  hasOpenCursor,
  mergeTransactions,
  parseSavedTxHistory,
  reconcileCursors,
} from '../src/lib/services/txHistory.ts';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function page(count: number, confirmed = true) {
  return Array.from({ length: count }, (_, index) => ({
    txid: `tx-${index}`,
    status: { confirmed },
  }));
}

function tx(txid: string, timestamp: number) {
  return {
    txid,
    timestamp,
    amount: 1,
    fee: 0,
    status: 'confirmed' as const,
    type: 'receive' as const,
    address: 'bc1q',
  };
}

assert(cursorAfterPage(page(TX_PAGE_SIZE - 1)) === null, 'a short page exhausts the address');
assert(
  cursorAfterPage(page(TX_PAGE_SIZE)) === `tx-${TX_PAGE_SIZE - 1}`,
  'a full confirmed page keeps the oldest txid as the cursor',
);
assert(
  cursorAfterPage([...page(3, false), ...page(TX_PAGE_SIZE)]) === `tx-${TX_PAGE_SIZE - 1}`,
  'mempool rows do not count toward the confirmed page',
);

const kept = reconcileCursors(
  ['a', 'b'],
  { a: 'deep', b: null, gone: 'stale' },
  { a: 'fresh', b: 'fresh', gone: 'fresh' },
  new Set(['fresh']),
);
assert(kept.a === 'deep', 'a full refresh keeps the deeper cursor when the new page overlaps');
assert(kept.b === 'fresh', 'an address with new history gets a cursor again');
assert(!('gone' in kept), 'addresses outside the wallet are dropped');
assert(
  reconcileCursors(['a'], { a: 'deep' }, { a: 'fresh' }, new Set()).a === 'fresh',
  'a tip that no longer overlaps stored history does not skip the gap',
);
assert(
  reconcileCursors(['a'], { a: 'deep' }, { a: null }).a === null,
  'a short first page clears the cursor',
);
assert(hasOpenCursor(kept) && !hasOpenCursor({ a: null }), 'hasMore follows open cursors');

const merged = mergeTransactions(
  [tx('old', 1), tx('same', 2)],
  [tx('same', 3), tx('new', 4)],
);
assert(
  merged.map(item => item.txid).join() === 'new,same,old',
  'newer rows stay first and incoming status replaces the same tx',
);
assert(merged.find(item => item.txid === 'same')?.timestamp === 3, 'a confirmed update replaces the stored row');
const pendingKept = mergeTransactions(
  [{ ...tx('pend', 8), status: 'pending' }],
  [{ ...tx('pend', 99), status: 'pending' }],
);
assert(pendingKept[0].timestamp === 8, 'refreshing a pending tx does not bump its time');

const capped = mergeTransactions(
  Array.from({ length: TX_HISTORY_CAP }, (_, index) => tx(`old-${index}`, index)),
  [tx('newest', TX_HISTORY_CAP + 5)],
);
assert(capped.length === TX_HISTORY_CAP, 'the saved list stays capped');
assert(capped[0].txid === 'newest', 'the cap drops the oldest row');

const raw = JSON.stringify({
  addressType: 'segwit-native',
  transactions: [tx('saved', 9), { txid: 'bad' }],
  cursors: { bc1q: 'cursor', empty: '' },
  savedAt: 11,
});
const parsed = parseSavedTxHistory(raw, 'segwit-native');
assert(parsed?.transactions.length === 1 && parsed.cursors.bc1q === 'cursor', 'saved history parses');
assert(parsed?.cursors.empty === null, 'blank cursors are exhausted');
assert(parseSavedTxHistory(raw, 'legacy') === null, 'a different address type does not paint');

console.log('Transaction history fixtures passed.');

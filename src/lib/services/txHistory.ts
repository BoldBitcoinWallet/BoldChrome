/**
 * Capped activity list and per-address Esplora cursors.
 * The 30-second HTTP cache stays in mempoolClient; this is the list the popup paints.
 */
import { storage } from './storage';

export const TX_PAGE_SIZE = 25;
export const TX_HISTORY_CAP = 300;

export type TxCursorMap = Record<string, string | null>;

export interface StoredTransaction {
  txid: string;
  timestamp: number;
  amount: number;
  fee: number;
  status: 'confirmed' | 'pending' | 'failed';
  type: 'send' | 'receive' | 'consolidation';
  address: string;
  from?: string;
  to?: string;
}

export interface SavedTxHistory {
  addressType: string;
  transactions: StoredTransaction[];
  cursors: TxCursorMap;
  savedAt: number;
}

type PageTx = { txid?: string; status?: { confirmed?: boolean } };

function historyKey(network: 'mainnet' | 'testnet'): 'txHistoryMainnet' | 'txHistoryTestnet' {
  return network === 'testnet' ? 'txHistoryTestnet' : 'txHistoryMainnet';
}

/** Next `/txs/chain` cursor. A short confirmed page means that address is exhausted. */
export function cursorAfterPage(page: PageTx[]): string | null {
  const confirmed = page.filter(tx => tx.txid && tx.status?.confirmed);
  if (confirmed.length < TX_PAGE_SIZE) return null;
  return confirmed[confirmed.length - 1].txid ?? null;
}

export function hasOpenCursor(cursors: TxCursorMap): boolean {
  return Object.values(cursors).some(cursor => !!cursor);
}

/**
 * A full first page keeps a deeper cursor only when that page still overlaps
 * history we already have. Otherwise the tip slid forward by more than one
 * page and the fresh cursor is the next safe place to continue.
 * A short first page exhausts the address. Addresses no longer watched are dropped.
 */
export function reconcileCursors(
  addresses: string[],
  previous: TxCursorMap,
  firstPages: TxCursorMap,
  knownTxids: ReadonlySet<string> = new Set(),
): TxCursorMap {
  const next: TxCursorMap = {};
  for (const address of addresses) {
    const fresh = firstPages[address] ?? null;
    const deeper = previous[address];
    next[address] = fresh && deeper && knownTxids.has(fresh) ? deeper : fresh;
  }
  return next;
}

/** Incoming rows win so a pending tx can become confirmed. Oldest rows fall off the cap. */
export function mergeTransactions<T extends { txid: string; timestamp: number; status?: string }>(
  existing: T[],
  incoming: T[],
  cap = TX_HISTORY_CAP,
): T[] {
  const byId = new Map<string, T>();
  for (const tx of existing) {
    if (tx.txid) byId.set(tx.txid, tx);
  }
  for (const tx of incoming) {
    if (!tx.txid) continue;
    const prev = byId.get(tx.txid);
    const pendingTimestamp = prev?.status === 'pending' && tx.status === 'pending';
    byId.set(tx.txid, pendingTimestamp ? { ...tx, timestamp: prev.timestamp } : tx);
  }
  return [...byId.values()]
    .sort((a, b) => b.timestamp - a.timestamp || a.txid.localeCompare(b.txid))
    .slice(0, cap);
}

function isStoredTransaction(value: unknown): value is StoredTransaction {
  if (!value || typeof value !== 'object') return false;
  const tx = value as StoredTransaction;
  return (
    typeof tx.txid === 'string' &&
    tx.txid.length > 0 &&
    typeof tx.timestamp === 'number' &&
    typeof tx.amount === 'number' &&
    (tx.status === 'confirmed' || tx.status === 'pending' || tx.status === 'failed') &&
    (tx.type === 'send' || tx.type === 'receive' || tx.type === 'consolidation') &&
    typeof tx.address === 'string'
  );
}

export function parseSavedTxHistory(raw: string | null, addressType: string): SavedTxHistory | null {
  if (!raw || !addressType) return null;
  try {
    const parsed = JSON.parse(raw) as SavedTxHistory;
    if (!parsed || parsed.addressType !== addressType || !Array.isArray(parsed.transactions)) return null;
    const transactions = parsed.transactions.filter(isStoredTransaction).slice(0, TX_HISTORY_CAP);
    const cursors: TxCursorMap = {};
    if (parsed.cursors && typeof parsed.cursors === 'object') {
      for (const [address, cursor] of Object.entries(parsed.cursors)) {
        cursors[address] = typeof cursor === 'string' && cursor ? cursor : null;
      }
    }
    return {
      addressType,
      transactions,
      cursors,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export async function loadTxHistory(
  network: 'mainnet' | 'testnet',
  addressType: string,
): Promise<SavedTxHistory | null> {
  const raw = await storage.get<string>(historyKey(network));
  return parseSavedTxHistory(raw, addressType);
}

export async function saveTxHistory(
  network: 'mainnet' | 'testnet',
  history: SavedTxHistory,
): Promise<void> {
  const transactions = history.transactions.slice(0, TX_HISTORY_CAP);
  await storage.set(
    historyKey(network),
    JSON.stringify({ ...history, transactions }),
  );
}

export async function clearTxHistory(): Promise<void> {
  await storage.remove(['txHistoryMainnet', 'txHistoryTestnet']);
}

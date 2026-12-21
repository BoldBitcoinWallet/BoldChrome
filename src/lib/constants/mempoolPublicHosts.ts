/**
 * Public mempool.space-compatible API bases.
 * Kept aligned with BoldWallet MAINNET_APIS / TESTNET_APIS; requires matching
 * `host_permissions` in static/manifest.json.
 */

export const DEFAULT_MAINNET_MEMPOOL_API_BASE = 'https://mempool.space/api';
export const DEFAULT_TESTNET_MEMPOOL_API_BASE =
  'https://mempool.space/testnet4/api';

/** Built-in mainnet fallbacks (same order as BoldWallet MAINNET_APIS). */
export const MAINNET_APIS: readonly string[] = [
  'https://mempool.space/api',
  'https://mempool.xxi.quest/api',
  'https://mempool.ninja/api',
  'https://mempool.emzy.de/api',
  'https://strategy.mempool.space/api',
  'https://benpool.mempool.space/api',
  'https://metaplanet.mempool.space/api',
];

/** Built-in testnet4 fallbacks (same order as BoldWallet TESTNET_APIS). */
export const TESTNET_APIS: readonly string[] = [
  'https://mempool.space/testnet4/api',
  'https://testnet4.xxi.quest/api',
];

/** Protocol + host (+ testnet4 path) roots for failover matching. */
export const MAINNET_PUBLIC_MEMPOOL_MIRROR_ROOTS: readonly string[] =
  MAINNET_APIS.map(url => url.replace(/\/api\/?$/i, ''));

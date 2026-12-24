/**
 * Mempool REST base URL normalization (aligned with BoldWallet mempoolApiBase.ts).
 */

export const CANONICAL_TESTNET_MEMPOOL_API_BASE =
  'https://mempool.space/testnet4/api';

export function normalizeMempoolApiRoot(url: string): string {
  return (url || '').trim().replace(/\/+$/, '').replace(/\/api\/?$/i, '');
}

/**
 * Normalize user-entered mempool API to end with `/api`.
 */
export function normalizeUserMempoolApiInput(url: string): string {
  if (!url || url.trim() === '') {
    return url;
  }
  let normalized = url.trim().replace(/\/+$/, '');
  if (!/\/api$/i.test(normalized)) {
    normalized = normalized + '/api';
  }
  return normalized;
}

export function isTestnetNetworkKey(network: string): boolean {
  return (
    network === 'testnet4' || network === 'testnet' || network === 'testnet3'
  );
}

const MAINNET_MEMPOOL_DEFAULT_ROOT = normalizeMempoolApiRoot(
  'https://mempool.space/api',
);

/**
 * True when the stored URL is a plausible Mempool testnet4 REST base.
 * Bare `/testnet/` (testnet3) URLs are rejected.
 */
export function isValidTestnetMempoolApiUrl(url: string): boolean {
  const u = (url || '').trim().toLowerCase();
  if (!u) {
    return false;
  }
  if (u === 'https://mempool.space/api') {
    return false;
  }
  const root = normalizeMempoolApiRoot(url);
  if (root === MAINNET_MEMPOOL_DEFAULT_ROOT) {
    return false;
  }
  if (u.includes('/testnet4')) {
    return true;
  }
  try {
    const host = new URL(u).hostname.toLowerCase();
    return host.startsWith('testnet4.') || host.startsWith('testnet.');
  } catch {
    return false;
  }
}

/**
 * Live BTC/fiat rates always come from mainnet `GET /api/v1/prices`.
 * Strip a trailing `/testnet4` only when it sits immediately before `/api`,
 * so `https://mempool.space/testnet4/api` stays `https://mempool.space/api`.
 */
export function mainnetPricesUrl(apiBase: string): string {
  const base = (apiBase || '')
    .replace(/\/+$/, '')
    .replace(/\/testnet4?(?=\/api\/?$)/, '');
  return `${base}/v1/prices`;
}

/**
 * Currency map from a mempool `/v1/prices` body.
 * Keeps positive 3-letter codes and drops `time`, `USD: -1`, and other fields.
 */
export function fiatRatesFromPrices(
  data: Record<string, unknown> | null | undefined,
): Record<string, number> {
  const rates: Record<string, number> = {};
  if (!data) return rates;
  for (const [key, value] of Object.entries(data)) {
    if (!/^[A-Z]{3}$/.test(key)) continue;
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      rates[key] = value;
    }
  }
  return rates;
}

/** Path `/testnet4` or a dedicated host such as testnet4.xxi.quest. */
export function hostIsTestnetApi(url: string): boolean {
  if (/\/testnet4(\/|$)/i.test(url || '')) {
    return true;
  }
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.startsWith('testnet4.') || host.startsWith('testnet.');
  } catch {
    return false;
  }
}

export function originPatternForUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return `${parsed.protocol}//${parsed.host}/*`;
  } catch {
    return null;
  }
}

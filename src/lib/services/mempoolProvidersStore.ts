/**
 * Mempool provider lists — `{url, enabled}` per network.
 * Enabled URLs are the only failover pool for that network.
 */
import { storage } from './storage';
import {
  CANONICAL_TESTNET_MEMPOOL_API_BASE,
  hostIsTestnetApi,
  isTestnetNetworkKey,
  normalizeMempoolApiRoot,
  normalizeUserMempoolApiInput,
} from './mempoolApiBase';
import {
  DEFAULT_MAINNET_MEMPOOL_API_BASE,
  MAINNET_APIS,
  TESTNET_APIS,
} from '../constants/mempoolPublicHosts';

export type MempoolProviderEntry = {
  url: string;
  enabled: boolean;
};

export const PROVIDER_SCHEME_ERROR =
  'Provider URLs must start with https:// or http://';

export type ProviderNetwork = 'mainnet' | 'testnet4';

export function providerNetworkKey(network: string): ProviderNetwork {
  return isTestnetNetworkKey(network) ? 'testnet4' : 'mainnet';
}

export function fallbackProviderUrl(network: string): string {
  return providerNetworkKey(network) === 'testnet4'
    ? CANONICAL_TESTNET_MEMPOOL_API_BASE
    : DEFAULT_MAINNET_MEMPOOL_API_BASE;
}

function entriesStorageKey(
  network: string,
): 'mempoolProvidersMainnet' | 'mempoolProvidersTestnet' {
  return providerNetworkKey(network) === 'testnet4'
    ? 'mempoolProvidersTestnet'
    : 'mempoolProvidersMainnet';
}

export function providerUrlMatchesNetwork(url: string, network: string): boolean {
  if (!isValidProviderUrl(url)) return false;
  if (providerNetworkKey(network) === 'testnet4') {
    return hostIsTestnetApi(url) && !/\/(?:testnet3?|signet)(?:\/|$)/i.test(new URL(url).pathname);
  }
  return !/\/testnet|\/signet/i.test(url);
}

type ProviderListListener = () => void;
const providerListListeners = new Set<ProviderListListener>();

function notifyMempoolProvidersChanged(): void {
  providerListListeners.forEach(fn => {
    try {
      fn();
    } catch {
      // ignore
    }
  });
}

export function subscribeMempoolProviders(fn: ProviderListListener): () => void {
  providerListListeners.add(fn);
  return () => {
    providerListListeners.delete(fn);
  };
}

export function normalizeProviderUrl(raw: string): string {
  return normalizeUserMempoolApiInput((raw || '').trim());
}

export function isValidProviderUrl(url: string): boolean {
  if (typeof url !== 'string' || !/^https?:\/\/[^/]/.test(url.trim())) return false;
  try {
    const parsed = new URL(url);
    return !!parsed.hostname && !parsed.username && !parsed.password &&
      !/[\\\s?#]/.test(url.trim());
  } catch {
    return false;
  }
}

export function urlsToProviderEntries(
  urls: string[],
  enabled = true,
): MempoolProviderEntry[] {
  const seen = new Set<string>();
  const out: MempoolProviderEntry[] = [];
  for (const raw of urls) {
    const url = normalizeProviderUrl(raw);
    if (!url || seen.has(url)) {
      continue;
    }
    seen.add(url);
    out.push({ url, enabled });
  }
  return out;
}

export function activeProviderUrls(list: MempoolProviderEntry[]): string[] {
  return list.filter(e => e.enabled === true && e.url).map(e => e.url);
}

export function providerListSummary(list: MempoolProviderEntry[]): string {
  const active = list.filter(e => e.enabled).length;
  const off = list.length - active;
  if (off > 0) {
    return `${active} active · ${off} off`;
  }
  return `${active} active`;
}

export function primaryProviderUrl(
  list: MempoolProviderEntry[],
  fallback: string = '',
): string {
  const active = activeProviderUrls(list);
  return active[0] || fallback;
}

export function hostnameFromMempoolApiBase(apiBase: string): string {
  const cleaned = (apiBase || '')
    .replace(/^https?:\/\//i, '')
    .replace(/\/api\/?$/i, '')
    .replace(/\/+$/, '');
  if (!cleaned) {
    return '';
  }
  const slash = cleaned.indexOf('/');
  if (slash < 0) {
    return cleaned;
  }
  const host = cleaned.slice(0, slash);
  const path = cleaned.slice(slash + 1).toLowerCase();
  if (path === 'testnet4' || path.startsWith('testnet4/')) {
    return `${host}/testnet4`;
  }
  if (path === 'testnet' || path.startsWith('testnet/')) {
    return `${host}/testnet`;
  }
  return host;
}

export type HeaderProviderDisplay = {
  host: string;
  extraCount: number;
  label: string;
};

export function headerProviderDisplayFromEntries(
  list: MempoolProviderEntry[],
  fallback: string,
): HeaderProviderDisplay {
  const active = activeProviderUrls(list);
  const primaryUrl = active[0] || fallback;
  const host = hostnameFromMempoolApiBase(primaryUrl);
  const enabledCount = active.length > 0 ? active.length : host ? 1 : 0;
  const extraCount = Math.max(0, enabledCount - 1);
  const label = host && extraCount > 0 ? `${host} +${extraCount}` : host;
  return { host, extraCount, label };
}

export function exclusiveEnable(
  url: string,
  list: MempoolProviderEntry[],
): MempoolProviderEntry[] {
  const target = normalizeProviderUrl(url);
  if (!target) {
    return list;
  }
  const root = normalizeMempoolApiRoot(target);
  let found = false;
  const next = list.map(e => {
    const match = normalizeMempoolApiRoot(e.url) === root;
    if (match) {
      found = true;
      return { url: target, enabled: true };
    }
    return { ...e, enabled: false };
  });
  if (!found) {
    next.unshift({ url: target, enabled: true });
  }
  return next;
}

/** Only explicitly enabled, valid endpoints can authorize a lookup. */
export function normalizeProviderEntries(
  list: MempoolProviderEntry[],
  network?: string,
): MempoolProviderEntry[] {
  const out: MempoolProviderEntry[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item.enabled !== 'boolean' || !isValidProviderUrl(item.url)) continue;
    const url = normalizeProviderUrl(item.url);
    if (seen.has(url) || (network && !providerUrlMatchesNetwork(url, network))) continue;
    seen.add(url);
    out.push({ url, enabled: item.enabled });
  }
  return out;
}

export function parseStoredProviderEntries(
  raw: string | null | undefined,
  network?: string,
): MempoolProviderEntry[] | null {
  if (!raw || !String(raw).trim()) {
    return null;
  }
  try {
    const parsed = JSON.parse(String(raw));
    if (!Array.isArray(parsed)) {
      return null;
    }
    const out = normalizeProviderEntries(parsed, network);
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

export function loadDefaultMempoolProviderEntries(
  network: string = 'mainnet',
): MempoolProviderEntry[] {
  const net = providerNetworkKey(network);
  const fallback = fallbackProviderUrl(net);
  const urls = net === 'testnet4' ? [...TESTNET_APIS] : [...MAINNET_APIS];
  const matching = urls.filter(url => providerUrlMatchesNetwork(url, net));
  const list = urlsToProviderEntries(
    matching.length > 0 ? matching : [fallback],
    true,
  );
  return list.length > 0 ? list : urlsToProviderEntries([fallback], true);
}

export function curatedProviderUrls(network: string): string[] {
  return loadDefaultMempoolProviderEntries(network).map(e => e.url);
}

export function ensureAtLeastOneEnabled(
  list: MempoolProviderEntry[],
  fallback: string = '',
): MempoolProviderEntry[] {
  if (list.length === 0) {
    return urlsToProviderEntries([fallback], true);
  }
  if (activeProviderUrls(list).length > 0) {
    return list;
  }
  return list.map((e, i) => ({ ...e, enabled: i === 0 }));
}

export async function saveMempoolProviderEntries(
  list: MempoolProviderEntry[],
  network: string = 'mainnet',
): Promise<MempoolProviderEntry[]> {
  const net = providerNetworkKey(network);
  const normalized = normalizeProviderEntries(list, net);
  if (!activeProviderUrls(normalized).length) {
    throw new Error(`Enable at least one valid ${net} lookup server.`);
  }
  await storage.set(entriesStorageKey(net), JSON.stringify(normalized));
  notifyMempoolProvidersChanged();
  return normalized;
}

export async function hasChosenMempoolProviders(
  network: string = 'mainnet',
): Promise<boolean> {
  return (await readProviderEntries(network, false)).length > 0;
}

/** The old global chosen flag cannot tell us which network was configured. */
async function readProviderEntries(
  network: string,
  migrateLegacy: boolean,
): Promise<MempoolProviderEntry[]> {
  const net = providerNetworkKey(network);
  const stored = await storage.get<string>(entriesStorageKey(net));
  if (stored != null) {
    // A corrupt or disabled list must not resurrect a previous legacy choice.
    const entries = parseStoredProviderEntries(stored, net) ?? [];
    return activeProviderUrls(entries).length ? entries : [];
  }
  if (net !== 'mainnet') return [];

  // Only the legacy empty string explicitly selected the default public pool.
  const legacy = await storage.get<string>('mempoolMainnetUrl');
  if (legacy == null || (legacy !== '' && !providerUrlMatchesNetwork(legacy, net))) return [];
  const curated = loadDefaultMempoolProviderEntries(net);
  const entries = legacy === '' ? curated : exclusiveEnable(legacy, curated);
  return migrateLegacy ? saveMempoolProviderEntries(entries, net) : entries;
}

/** Defaults are UI suggestions only; absent a saved choice, return no hosts. */
export async function loadMempoolProviderEntries(
  network: string = 'mainnet',
): Promise<MempoolProviderEntry[]> {
  return readProviderEntries(network, true);
}

export async function ensureMempoolProvidersSeeded(
  network: string = 'mainnet',
): Promise<string[]> {
  return activeProviderUrls(await loadMempoolProviderEntries(network));
}

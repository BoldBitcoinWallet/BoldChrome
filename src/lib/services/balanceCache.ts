/**
 * Last complete balance snapshot per network, painted instantly on reopen
 * while a fresh sync runs. Mirrors the txHistory keying: a snapshot is only
 * valid for the exact address-type + address set it was aggregated over.
 */
import { storage } from './storage';

export interface SavedBalance {
  addressType: string;
  addresses: string[];
  btc: string;
  usd: string;
  savedAt: number;
}

function balanceKey(network: 'mainnet' | 'testnet'): 'balanceCacheMainnet' | 'balanceCacheTestnet' {
  return network === 'testnet' ? 'balanceCacheTestnet' : 'balanceCacheMainnet';
}

function sorted(addresses: readonly string[]): string[] {
  return [...addresses].sort();
}

function isAmount(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Number(value)) && Number(value) >= 0;
}

export function parseSavedBalance(
  raw: string | null,
  addressType: string,
  addresses: readonly string[],
): SavedBalance | null {
  if (!raw || !addressType || !addresses.length) return null;
  try {
    const parsed = JSON.parse(raw) as SavedBalance;
    if (!parsed || parsed.addressType !== addressType) return null;
    if (!isAmount(parsed.btc) || !isAmount(parsed.usd)) return null;
    if (!Array.isArray(parsed.addresses) || !parsed.addresses.length) return null;
    const saved = sorted(parsed.addresses.filter((a) => typeof a === 'string' && a));
    const current = sorted(addresses);
    if (saved.length !== current.length || saved.some((a, i) => a !== current[i])) return null;
    return {
      addressType,
      addresses: saved,
      btc: parsed.btc,
      usd: parsed.usd,
      savedAt: typeof parsed.savedAt === 'number' && parsed.savedAt > 0 ? parsed.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export async function loadBalanceCache(
  network: 'mainnet' | 'testnet',
  addressType: string,
  addresses: readonly string[],
): Promise<SavedBalance | null> {
  const raw = await storage.get<string>(balanceKey(network));
  return parseSavedBalance(raw, addressType, addresses);
}

export async function saveBalanceCache(
  network: 'mainnet' | 'testnet',
  snapshot: SavedBalance,
): Promise<void> {
  await storage.set(
    balanceKey(network),
    JSON.stringify({ ...snapshot, addresses: sorted(snapshot.addresses) }),
  );
}

export async function clearBalanceCache(): Promise<void> {
  await storage.remove(['balanceCacheMainnet', 'balanceCacheTestnet']);
}

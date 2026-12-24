/**
 * Blockchain Service
 * Fetches Bitcoin blockchain data via explicitly configured Esplora providers.
 * HTTP layer: mempoolClient (cache, dedup, optional failover).
 */

import { mempoolClient } from './mempoolClient';
import { fiatRatesFromPrices, mainnetPricesUrl } from './mempoolApiBase';
import { MAINNET_APIS } from '../constants/mempoolPublicHosts';
import {
  activeProviderUrls,
  headerProviderDisplayFromEntries,
  loadMempoolProviderEntries,
  normalizeProviderEntries,
  primaryProviderUrl,
  providerNetworkKey,
  type HeaderProviderDisplay,
  type MempoolProviderEntry,
  type ProviderNetwork,
} from './mempoolProvidersStore';

export interface UTXO {
  txid: string;
  vout: number;
  value: number;
  status: {
    confirmed: boolean;
    block_height?: number;
    block_hash?: string;
    block_time?: number;
  };
}

export interface Transaction {
  txid: string;
  version: number;
  locktime: number;
  size: number;
  weight: number;
  fee: number;
  vin: Array<{
    txid: string;
    vout: number;
    prevout: {
      scriptpubkey: string;
      scriptpubkey_address: string;
      scriptpubkey_type: string;
      value: number;
    };
    scriptsig: string;
    witness?: string[];
    is_coinbase: boolean;
    sequence: number;
  }>;
  vout: Array<{
    scriptpubkey: string;
    scriptpubkey_address: string;
    scriptpubkey_type: string;
    value: number;
  }>;
  status: {
    confirmed: boolean;
    block_height?: number;
    block_hash?: string;
    block_time?: number;
  };
}

export interface AddressStats {
  address: string;
  chain_stats: {
    funded_txo_count: number;
    funded_txo_sum: number;
    spent_txo_count: number;
    spent_txo_sum: number;
    tx_count: number;
  };
  mempool_stats: {
    funded_txo_count: number;
    funded_txo_sum: number;
    spent_txo_count: number;
    spent_txo_sum: number;
    tx_count: number;
  };
}

export interface FeeEstimate {
  [blocks: string]: number;
}

/** Mempool.space /v1/fees/recommended response (sat/vB). */
export interface RecommendedFees {
  fastestFee: number;
  halfHourFee: number;
  hourFee: number;
  economyFee?: number;
  minimumFee?: number;
}

const FETCH_TIMEOUT_MS = 5000;

/** Minimum pause between uncached Esplora address calls (stats / utxo / txs). */
const ESPLORA_INTER_REQUEST_GAP_MS = 320;

const RATE_LIMIT_DEFAULT_BACKOFF_MS = 5_000;
const MAX_429_RETRIES = 2;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function userFacingHttpError(status: number, apiKind: string): string {
  if (status === 429) {
    return `Too many requests (${apiKind}): explorer API asked us to slow down (HTTP 429). Wait a minute, then retry — or switch to your own mempool/explorer URL under settings if this keeps happening.`;
  }
  if (status === 503 || status === 502) {
    return `Explorer (${apiKind}) is temporarily unavailable (HTTP ${status}). Try again in a moment.`;
  }
  return `Explorer API (${apiKind}) failed (HTTP ${status}).`;
}

type Network = ProviderNetwork | 'testnet';

class BlockchainService {
  private network: ProviderNetwork = 'mainnet';
  private entries: Record<ProviderNetwork, MempoolProviderEntry[]> = {
    mainnet: [],
    testnet4: [],
  };

  private exploraConcurrencyChain: Promise<void> = Promise.resolve();
  private exploraLastRequestDoneAt = 0;

  /** Enabled URLs only. Disabled hosts never enter the failover pool. */
  private syncPublicHostsFromEntries(): void {
    const previous = mempoolClient.getEnabledHosts();
    mempoolClient.setPublicBases(activeProviderUrls(this.entries[this.network]));
    const current = mempoolClient.getEnabledHosts();
    if (previous.length !== current.length || previous.some((host, i) => host !== current[i])) {
      this.clearCache();
    }
  }

  private async withExploraAddressSerialized<T>(
    worker: () => Promise<T>,
  ): Promise<T> {
    const prev = this.exploraConcurrencyChain;
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    this.exploraConcurrencyChain = gate;
    await prev;

    if (this.exploraLastRequestDoneAt > 0) {
      const gap = Math.max(
        0,
        ESPLORA_INTER_REQUEST_GAP_MS -
          (Date.now() - this.exploraLastRequestDoneAt),
      );
      if (gap > 0) await sleep(gap);
    }

    try {
      return await worker();
    } finally {
      this.exploraLastRequestDoneAt = Date.now();
      release();
    }
  }

  /**
   * Serialized Esplora address calls + 429 retries with backoff outside the mutex
   * (never sleep inside withExploraAddressSerialized).
   */
  private async fetchJsonEsploraWith429Retries<T>(
    url: string,
    apiKind: string,
  ): Promise<T> {
    let lastStatus = 0;
    for (let attempt = 0; attempt <= MAX_429_RETRIES; attempt++) {
      const res = await this.withExploraAddressSerialized(() => {
        // Queued requests and 429 retries may outlive a provider/network change.
        if (!url.startsWith(`${this.getBaseUrl()}/`)) {
          throw new Error('Lookup servers changed during request.');
        }
        return mempoolClient.get<T>(url, { timeoutMs: FETCH_TIMEOUT_MS });
      });

      if (res.ok) {
        return res.data;
      }

      lastStatus = res.status;

      if (res.status === 429 && attempt < MAX_429_RETRIES) {
        const waitMs =
          res.retryAfterSeconds != null
            ? Math.min(120_000, Math.max(500, res.retryAfterSeconds * 1000))
            : RATE_LIMIT_DEFAULT_BACKOFF_MS;
        console.warn(
          `[Blockchain] ${apiKind} rate limited (429), waiting ${waitMs}ms (attempt ${attempt + 1}/${MAX_429_RETRIES})`,
        );
        await sleep(waitMs);
        continue;
      }

      throw new Error(userFacingHttpError(res.status, apiKind));
    }
    throw new Error(userFacingHttpError(lastStatus, apiKind));
  }

  setNetwork(network: Network) {
    this.network = providerNetworkKey(network);
    this.syncPublicHostsFromEntries();
  }

  /** Apply a saved provider list for the given network. */
  setProviderEntries(
    entries: MempoolProviderEntry[],
    network: Network = this.network,
  ): void {
    const net = providerNetworkKey(network);
    this.entries[net] = normalizeProviderEntries(entries, net);
    if (net === this.network) this.syncPublicHostsFromEntries();
  }

  async loadAndApplyProviders(
    network: Network = this.network,
  ): Promise<MempoolProviderEntry[]> {
    const entries = await loadMempoolProviderEntries(network);
    this.setProviderEntries(entries, network);
    return entries;
  }

  /** @deprecated Prefer setProviderEntries. Kept for any leftover single-URL callers. */
  setMempoolMainnet(url: string | null | undefined): void {
    this.setProviderEntries(url ? [{ url, enabled: true }] : [], 'mainnet');
  }

  getMempoolDisplayName(): string {
    return this.getHeaderProviderDisplay().label;
  }

  getHeaderProviderDisplay(): HeaderProviderDisplay {
    return headerProviderDisplayFromEntries(this.entries[this.network], '');
  }

  hasProvidersFor(network: Network): boolean {
    return providerNetworkKey(network) === this.network &&
      !!primaryProviderUrl(this.entries[this.network]);
  }

  private getBaseUrl(): string {
    const base = primaryProviderUrl(this.entries[this.network]);
    if (!base) throw new Error(`Choose lookup servers for ${this.network} first.`);
    return base;
  }

  async getAddressStats(address: string): Promise<AddressStats> {
    console.log('[Blockchain] Fetching address stats:', address);
    const url = `${this.getBaseUrl()}/address/${address}`;
    try {
      return await this.fetchJsonEsploraWith429Retries<AddressStats>(
        url,
        'address stats',
      );
    } catch (error) {
      console.error('[Blockchain] Error fetching address stats:', error);
      throw error;
    }
  }

  async getBalance(address: string): Promise<{
    confirmed: number;
    unconfirmed: number;
    total: number;
  }> {
    const stats = await this.getAddressStats(address);

    const confirmed =
      stats.chain_stats.funded_txo_sum - stats.chain_stats.spent_txo_sum;
    const unconfirmed =
      stats.mempool_stats.funded_txo_sum - stats.mempool_stats.spent_txo_sum;

    return {
      confirmed,
      unconfirmed,
      total: confirmed + unconfirmed,
    };
  }

  async getUTXOs(address: string): Promise<UTXO[]> {
    console.log('[Blockchain] Fetching UTXOs for:', address);
    const url = `${this.getBaseUrl()}/address/${address}/utxo`;
    try {
      return await this.fetchJsonEsploraWith429Retries<UTXO[]>(url, 'UTXOs');
    } catch (error) {
      console.error('[Blockchain] Error fetching UTXOs:', error);
      throw error;
    }
  }

  async getTransactions(
    address: string,
    afterTxid?: string,
  ): Promise<Transaction[]> {
    console.log('[Blockchain] Fetching transactions for:', address);

    let url = `${this.getBaseUrl()}/address/${address}/txs`;
    if (afterTxid) {
      url += `/chain/${afterTxid}`;
    }

    try {
      return await this.fetchJsonEsploraWith429Retries<Transaction[]>(
        url,
        'transactions',
      );
    } catch (error) {
      console.error('[Blockchain] Error fetching transactions:', error);
      throw error;
    }
  }

  async getTransaction(txid: string): Promise<Transaction> {
    console.log('[Blockchain] Fetching transaction:', txid);
    const url = `${this.getBaseUrl()}/tx/${txid}`;
    try {
      const res = await mempoolClient.get<Transaction>(url, {
        timeoutMs: FETCH_TIMEOUT_MS,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return res.data;
    } catch (error) {
      console.error('[Blockchain] Error fetching transaction:', error);
      throw error;
    }
  }

  async getTransactionHex(txid: string): Promise<string> {
    console.log('[Blockchain] Fetching transaction hex:', txid);
    const url = `${this.getBaseUrl()}/tx/${txid}/hex`;
    try {
      const res = await mempoolClient.getText(url, { timeoutMs: FETCH_TIMEOUT_MS });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return res.data;
    } catch (error) {
      console.error('[Blockchain] Error fetching transaction hex:', error);
      throw error;
    }
  }

  async getFeeEstimates(): Promise<RecommendedFees> {
    const url = `${this.getBaseUrl()}/v1/fees/recommended`;
    // Review and confirmation must not read the same cached 30-second quote.
    mempoolClient.invalidate(url);
    const res = await mempoolClient.get<RecommendedFees>(url, {timeoutMs: FETCH_TIMEOUT_MS});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.data;
  }

  async broadcastTransaction(txHex: string): Promise<string> {
    console.log('[Blockchain] Broadcasting transaction');
    const url = `${this.getBaseUrl()}/tx`;
    try {
      const res = await mempoolClient.postPlain(url, txHex, {
        timeoutMs: FETCH_TIMEOUT_MS,
      });
      if (!res.ok) {
        throw new Error(`Broadcast failed: ${res.data || res.status}`);
      }
      const txid = res.data;
      console.log('[Blockchain] Transaction broadcasted:', txid);
      return txid;
    } catch (error) {
      console.error('[Blockchain] Error broadcasting transaction:', error);
      throw error;
    }
  }

  async getBlockHeight(): Promise<number> {
    console.log('[Blockchain] Fetching block height');
    const url = `${this.getBaseUrl()}/blocks/tip/height`;
    try {
      const res = await mempoolClient.getText(url, { timeoutMs: FETCH_TIMEOUT_MS });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const height = parseInt(res.data.trim(), 10);
      if (Number.isNaN(height)) {
        throw new Error('Invalid block height response');
      }
      return height;
    } catch (error) {
      console.error('[Blockchain] Error fetching block height:', error);
      throw error;
    }
  }

  async getBitcoinPrice(): Promise<number> {
    const rates = await this.getBitcoinPrices();
    return rates.USD ?? 0;
  }

  async getBitcoinPrices(): Promise<Record<string, number>> {
    // Testnet4 `/v1/prices` returns USD: -1. Match the phone: quotes always
    // come from mainnet, using the public mainnet defaults while on testnet.
    const urls =
      this.network === 'testnet4'
        ? MAINNET_APIS.map(mainnetPricesUrl)
        : [`${this.getBaseUrl()}/v1/prices`];

    for (const url of urls) {
      try {
        const res = await mempoolClient.get<Record<string, unknown>>(url, {
          timeoutMs: FETCH_TIMEOUT_MS,
        });
        if (!res.ok) continue;
        const rates = fiatRatesFromPrices(res.data);
        if (Object.keys(rates).length) return rates;
        mempoolClient.invalidate(url);
      } catch (error) {
        console.error('[Blockchain] Error fetching Bitcoin prices:', error);
      }
    }

    // A private provider may omit prices. Do not contact an unselected public API.
    return {};
  }

  clearCache() {
    mempoolClient.invalidateAll();
    console.log('[Blockchain] Cache cleared');
  }
}

export const blockchain = new BlockchainService();

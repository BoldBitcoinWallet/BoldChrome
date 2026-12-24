/**
 * MempoolClient — HTTP cache + in-flight deduplication + enabled-host failover.
 * Ported from BoldWallet/services/MempoolClient.ts (RN → extension: no session abort by default).
 *
 * Cache keys are host-independent (path + query + optional body) so mirrors can share entries
 * when failover is enabled via setPublicBases(). Requests stay on the same chain.
 */

import { hostIsTestnetApi, normalizeMempoolApiRoot } from './mempoolApiBase';
import { rankedHosts, recordMempoolAttempt } from './mempoolHealth';

// ---------------------------------------------------------------------------
// Config (BoldWallet HdOptionsConfig defaults, inlined for extension)
// ---------------------------------------------------------------------------

const DEFAULT_FETCH_TIMEOUT_MS = 5000;
const DEFAULT_MEMPOOL_TTL_MS = 15_000;
const TRANSACTION_DB_TTL_MS = 30_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function combineSignals(
  callerSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal,
): AbortSignal {
  if (!callerSignal) {
    return timeoutSignal;
  }
  const combined = new AbortController();

  if (callerSignal.aborted || timeoutSignal.aborted) {
    combined.abort();
    return combined.signal;
  }

  callerSignal.addEventListener('abort', () => combined.abort(), { once: true });
  timeoutSignal.addEventListener('abort', () => combined.abort(), { once: true });
  return combined.signal;
}

function parseRetryAfter(value: string | null): number | null {
  if (value == null || value.trim() === '') return null;
  const trimmed = value.trim();
  const asNum = parseInt(trimmed, 10);
  if (!Number.isNaN(asNum) && asNum > 0) return asNum;
  const asDate = Date.parse(trimmed);
  if (!Number.isNaN(asDate)) {
    const seconds = Math.ceil((asDate - Date.now()) / 1000);
    return seconds > 0 ? seconds : null;
  }
  return null;
}

function stripHost(url: string): string {
  const m = url.match(/^https?:\/\/[^/]+(\/.*)/);
  return m ? m[1] : url;
}

function extractHost(url: string): string {
  const m = url.match(/^(https?:\/\/[^/]+)/);
  return m ? m[1] : '';
}

function isAbortOrTimeout(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const name = (err as { name?: string }).name ?? '';
  const message = (err as { message?: string }).message ?? '';
  return name === 'AbortError' || /timeout|aborted/i.test(message);
}

function observeAttempt(
  startedAt: number,
  outcome: { ok: boolean; timeout?: boolean; status: number },
  tryUrl: string,
): void {
  recordMempoolAttempt({
    ok: outcome.ok,
    timeout: outcome.timeout ?? false,
    status: outcome.status,
    durationMs: Date.now() - startedAt,
    at: Date.now(),
    // Probes and live requests must update the same provider entry. Never
    // retain an address or transaction path in the health map.
    host: normalizeMempoolApiRoot(tryUrl.replace(/\/api\/.*$/i, '')) || undefined,
  });
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface MempoolResponse<T = unknown> {
  ok: boolean;
  status: number;
  data: T;
  /** Present when status === 429 and server sent Retry-After (clamped 1–120 s). */
  retryAfterSeconds?: number;
}

interface CacheEntry {
  data: unknown;
  expiresAt: number;
}

const ADDRESS_TXS_TTL_PATTERN = /\/address\/[^/]+\/txs/;

const TTL_RULES: ReadonlyArray<[RegExp, number]> = [
  [/\/tx\/[a-fA-F0-9]{64}\/hex$/, 300_000],
  [/\/tx\/[a-fA-F0-9]{64}$/, 300_000],
  [/\/blocks\/tip\/height$/, 15_000],
  [/\/v1\/fees\/recommended/, 30_000],
  [/\/v1\/prices/, 60_000],
];

function ttlForUrl(url: string): number {
  if (ADDRESS_TXS_TTL_PATTERN.test(url)) {
    return TRANSACTION_DB_TTL_MS;
  }
  for (const [pattern, ttl] of TTL_RULES) {
    if (pattern.test(url)) {
      return ttl;
    }
  }
  return DEFAULT_MEMPOOL_TTL_MS;
}

function buildKey(url: string, body?: string): string {
  const path = stripHost(url);
  return body ? `${path}\x00${body}` : path;
}

const dbg = (...args: unknown[]) => {
  if (import.meta.env?.DEV) {
    console.debug('[MempoolClient]', ...args);
  }
};

// ---------------------------------------------------------------------------
// MempoolClient
// ---------------------------------------------------------------------------

class MempoolClient {
  private static _instance: MempoolClient;

  private readonly _cache = new Map<string, CacheEntry>();
  private readonly _inflight = new Map<string, Promise<MempoolResponse<unknown>>>();
  private _enabledHosts: string[] = [];

  private constructor() {}

  static getInstance(): MempoolClient {
    if (!MempoolClient._instance) {
      MempoolClient._instance = new MempoolClient();
    }
    return MempoolClient._instance;
  }

  setPublicBases(bases: string[]): void {
    const hosts = [
      ...new Set(
        bases
          .map(b => b.replace(/\/+$/, '').replace(/\/api\/?$/, ''))
          .filter(Boolean),
      ),
    ];
    this._enabledHosts = hosts;
    dbg(
      'enabled hosts updated —',
      hosts.length ? hosts : '(cleared — no multi-host failover)',
    );
  }

  getEnabledHosts(): string[] {
    return [...this._enabledHosts];
  }

  /**
   * Failover candidates: only registered enabled hosts on the same chain.
   * A disabled or unknown host is rewritten onto the enabled pool.
   */
  private _getUrlsToTry(url: string): string[] | null {
    if (this._enabledHosts.length === 0) return null;
    const requestIsTestnet = hostIsTestnetApi(url);
    const pool = this._enabledHosts.filter(
      host => hostIsTestnetApi(host) === requestIsTestnet,
    );
    if (pool.length === 0) return null;

    const matched = [...pool]
      .sort((a, b) => b.length - a.length)
      .find(host => url.startsWith(`${host}/`));
    let path: string;
    if (matched) {
      path = url.slice(matched.length);
    } else if (!requestIsTestnet) {
      const host = extractHost(url);
      path = host ? url.slice(host.length) : url.startsWith('/') ? url : `/${url}`;
    } else {
      const marker = url.toLowerCase().indexOf('/testnet4');
      path = marker >= 0 ? url.slice(marker + '/testnet4'.length) : '';
    }
    if (!path.startsWith('/')) {
      path = `/${path}`;
    }

    if (pool.length === 1) {
      const only = pool[0];
      if (matched === only) return null;
      return [only + path];
    }

    const ordered = rankedHosts(pool);
    return ordered.map(host => host + path);
  }

  /**
   * GET JSON with cache + dedup + optional failover.
   */
  async get<T = unknown>(
    url: string,
    init?: RequestInit & { ttl?: number; timeoutMs?: number },
  ): Promise<MempoolResponse<T>> {
    const bodyStr = init?.body != null ? String(init.body) : undefined;
    const key = buildKey(url, bodyStr);
    const now = Date.now();

    const cached = this._cache.get(key);
    if (cached && cached.expiresAt > now) {
      dbg('cache hit', url.slice(-80));
      return { ok: true, status: 200, data: cached.data as T };
    }

    const existing = this._inflight.get(key);
    if (existing) {
      dbg('dedup in-flight', url.slice(-80));
      return existing as Promise<MempoolResponse<T>>;
    }

    const ttl = init?.ttl ?? ttlForUrl(url);
    const { ttl: _ttl, timeoutMs: timeoutOverride, signal: callerSignal, ...restInit } =
      (init ?? {}) as RequestInit & { ttl?: number; timeoutMs?: number };
    const fetchTimeoutMs = timeoutOverride ?? DEFAULT_FETCH_TIMEOUT_MS;

    const urls = this._getUrlsToTry(url) ?? [url];

    const promise = (async (): Promise<MempoolResponse<unknown>> => {
      let lastResult: MempoolResponse<unknown> | null = null;
      let lastError: unknown = null;

      try {
        for (let attempt = 0; attempt < urls.length; attempt++) {
          const tryUrl = urls[attempt];
          const timeoutController = new AbortController();
          const timeoutId = setTimeout(
            () => timeoutController.abort(),
            fetchTimeoutMs,
          );
          const timeAndCaller = combineSignals(
            callerSignal as AbortSignal | undefined,
            timeoutController.signal,
          );
          const startedAt = Date.now();

          try {
            const res = await fetch(tryUrl, { ...restInit, signal: timeAndCaller });
            clearTimeout(timeoutId);
            observeAttempt(startedAt, { ok: res.ok, status: res.status }, tryUrl);

            if (res.ok) {
              const data = (await res.json()) as unknown;
              this._cache.set(key, { data, expiresAt: Date.now() + ttl });
              dbg('fetched and cached', tryUrl.slice(-80), `(ttl ${ttl / 1000}s)`);
              return { ok: true, status: res.status, data };
            }

            dbg('non-ok response', res.status, tryUrl.slice(-80));
            await res.text().catch(() => {});
            const out: MempoolResponse<unknown> = {
              ok: false,
              status: res.status,
              data: null as unknown,
            };
            if (res.status === 429) {
              const raw = res.headers.get('Retry-After');
              const seconds = parseRetryAfter(raw);
              if (seconds != null) {
                out.retryAfterSeconds = Math.min(120, Math.max(1, seconds));
                dbg('429 Retry-After', raw, '→', out.retryAfterSeconds, 's');
              }
            }
            lastResult = out;

            if (attempt < urls.length - 1) {
              const doFailover =
                res.status >= 500 ||
                res.status === 429 ||
                (urls.length > 1 && !res.ok);
              if (doFailover) {
                dbg('failover →', urls[attempt + 1].slice(-80));
                continue;
              }
            }
            return out;
          } catch (err) {
            clearTimeout(timeoutId);
            lastError = err;
            observeAttempt(
              startedAt,
              { ok: false, timeout: isAbortOrTimeout(err), status: 0 },
              tryUrl,
            );
            dbg('fetch error', tryUrl.slice(-80), err);

            if ((callerSignal as AbortSignal | undefined)?.aborted) {
              throw err;
            }

            if (attempt < urls.length - 1) {
              dbg('failover →', urls[attempt + 1].slice(-80));
              continue;
            }
          }
        }

        if (lastResult) return lastResult;
        throw lastError;
      } finally {
        this.releaseInflight(key);
      }
    })();

    this.trackInflight(key, promise);
    return promise as Promise<MempoolResponse<T>>;
  }

  /**
   * GET plaintext (e.g. /tx/:id/hex, /blocks/tip/height).
   */
  async getText(
    url: string,
    init?: RequestInit & { ttl?: number; timeoutMs?: number },
  ): Promise<MempoolResponse<string>> {
    const bodyStr = init?.body != null ? String(init.body) : undefined;
    const key = `\x02TEXT\x02${buildKey(url, bodyStr)}`;
    const now = Date.now();

    const cached = this._cache.get(key);
    if (cached && cached.expiresAt > now) {
      dbg('cache hit text', url.slice(-80));
      return { ok: true, status: 200, data: String(cached.data) };
    }

    const existing = this._inflight.get(key);
    if (existing) {
      return existing as Promise<MempoolResponse<string>>;
    }

    const ttl = init?.ttl ?? ttlForUrl(url);
    const { ttl: _ttl, timeoutMs: timeoutOverride, signal: callerSignal, ...restInit } =
      (init ?? {}) as RequestInit & { ttl?: number; timeoutMs?: number };
    const fetchTimeoutMs = timeoutOverride ?? DEFAULT_FETCH_TIMEOUT_MS;
    const urls = this._getUrlsToTry(url) ?? [url];

    const promise = (async (): Promise<MempoolResponse<string>> => {
      let lastResult: MempoolResponse<string> | null = null;
      let lastError: unknown = null;

      try {
        for (let attempt = 0; attempt < urls.length; attempt++) {
          const tryUrl = urls[attempt];
          const timeoutController = new AbortController();
          const timeoutId = setTimeout(
            () => timeoutController.abort(),
            fetchTimeoutMs,
          );
          const timeAndCaller = combineSignals(
            callerSignal as AbortSignal | undefined,
            timeoutController.signal,
          );
          const startedAt = Date.now();

          try {
            const res = await fetch(tryUrl, { ...restInit, signal: timeAndCaller });
            clearTimeout(timeoutId);
            observeAttempt(startedAt, { ok: res.ok, status: res.status }, tryUrl);

            if (res.ok) {
              const data = await res.text();
              this._cache.set(key, { data, expiresAt: Date.now() + ttl });
              dbg('fetched text and cached', tryUrl.slice(-80));
              return { ok: true, status: res.status, data };
            }

            await res.text().catch(() => {});
            const out: MempoolResponse<string> = {
              ok: false,
              status: res.status,
              data: '',
            };
            if (res.status === 429) {
              const raw = res.headers.get('Retry-After');
              const seconds = parseRetryAfter(raw);
              if (seconds != null) {
                out.retryAfterSeconds = Math.min(120, Math.max(1, seconds));
              }
            }
            lastResult = out;

            if (attempt < urls.length - 1) {
              const doFailover =
                res.status >= 500 ||
                res.status === 429 ||
                (urls.length > 1 && !res.ok);
              if (doFailover) continue;
            }
            return out;
          } catch (err) {
            clearTimeout(timeoutId);
            lastError = err;
            observeAttempt(
              startedAt,
              { ok: false, timeout: isAbortOrTimeout(err), status: 0 },
              tryUrl,
            );
            if ((callerSignal as AbortSignal | undefined)?.aborted) {
              throw err;
            }
            if (attempt < urls.length - 1) continue;
          }
        }

        if (lastResult) return lastResult;
        throw lastError;
      } finally {
        this.releaseInflight(key);
      }
    })();

    this.trackInflight(key, promise);
    return promise;
  }

  /**
   * POST plaintext body (broadcast). Uncached.
   */
  async postPlain(
    url: string,
    body: string,
    init?: RequestInit & { timeoutMs?: number },
  ): Promise<MempoolResponse<string>> {
    const key = `\x02POST\x02${Date.now()}:${Math.random().toString(36).slice(2)}`;
    const promise = (async (): Promise<MempoolResponse<string>> => {
      await Promise.resolve();
      const { timeoutMs: timeoutOverride, signal: callerSignal, ...restInit } =
        (init ?? {}) as RequestInit & { timeoutMs?: number };
      const fetchTimeoutMs = timeoutOverride ?? DEFAULT_FETCH_TIMEOUT_MS;
      const urls = this._getUrlsToTry(url) ?? [url];

      let lastResult: MempoolResponse<string> | null = null;
      let lastError: unknown = null;

      try {
        for (let attempt = 0; attempt < urls.length; attempt++) {
          const tryUrl = urls[attempt];
          const timeoutController = new AbortController();
          const timeoutId = setTimeout(
            () => timeoutController.abort(),
            fetchTimeoutMs,
          );
          const timeAndCaller = combineSignals(
            callerSignal as AbortSignal | undefined,
            timeoutController.signal,
          );
          const startedAt = Date.now();

          try {
            const res = await fetch(tryUrl, {
              ...restInit,
              method: 'POST',
              headers: {
                'Content-Type': 'text/plain',
                ...restInit.headers,
              },
              body,
              signal: timeAndCaller,
            });
            clearTimeout(timeoutId);
            observeAttempt(startedAt, { ok: res.ok, status: res.status }, tryUrl);

            if (res.ok) {
              const data = await res.text();
              return { ok: true, status: res.status, data };
            }

            const errText = await res.text().catch(() => '');
            const out: MempoolResponse<string> = {
              ok: false,
              status: res.status,
              data: errText,
            };
            lastResult = out;

            if (attempt < urls.length - 1) {
              const doFailover =
                res.status >= 500 ||
                res.status === 429 ||
                (urls.length > 1 && !res.ok);
              if (doFailover) continue;
            }
            return out;
          } catch (err) {
            clearTimeout(timeoutId);
            lastError = err;
            observeAttempt(
              startedAt,
              { ok: false, timeout: isAbortOrTimeout(err), status: 0 },
              tryUrl,
            );
            if ((callerSignal as AbortSignal | undefined)?.aborted) {
              throw err;
            }
            if (attempt < urls.length - 1) continue;
          }
        }

        if (lastResult) return lastResult;
        throw lastError;
      } finally {
        this.releaseInflight(key);
      }
    })();

    this.trackInflight(key, promise);
    return promise;
  }

  invalidate(urlPrefix: string): void {
    const prefix = stripHost(urlPrefix);
    let count = 0;
    for (const key of [...this._cache.keys()]) {
      const pathKey = key.startsWith('\x02TEXT\x02') ? key.slice(7) : key;
      if (pathKey.startsWith(prefix)) {
        this._cache.delete(key);
        count++;
      }
    }
    if (count > 0) {
      dbg('invalidated', count, 'entries matching', prefix);
    }
  }

  invalidateAll(): void {
    const count = this._cache.size;
    this._cache.clear();
    dbg('full cache clear —', count, 'entries removed');
  }

  get cacheSize(): number {
    return this._cache.size;
  }

  get inflightCount(): number {
    return this._inflight.size;
  }

  private readonly _activityListeners = new Set<(count: number) => void>();

  private trackInflight(key: string, promise: Promise<unknown>): void {
    this._inflight.set(key, promise as Promise<MempoolResponse<unknown>>);
    this.emitActivity();
  }

  private releaseInflight(key: string): void {
    this._inflight.delete(key);
    this.emitActivity();
  }

  private emitActivity(): void {
    const count = this._inflight.size;
    for (const listener of this._activityListeners) {
      try {
        listener(count);
      } catch {
        // A subscriber must not stop the others.
      }
    }
  }

  /** Fires with the number of mempool requests currently in flight. */
  subscribeActivity(listener: (count: number) => void): () => void {
    this._activityListeners.add(listener);
    listener(this._inflight.size);
    return () => {
      this._activityListeners.delete(listener);
    };
  }
}

export const mempoolClient = MempoolClient.getInstance();
export default mempoolClient;

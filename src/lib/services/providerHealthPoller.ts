/**
 * One-shot tip-hash probes for the provider editor.
 */
import { recordMempoolAttempt } from './mempoolHealth';
import { normalizeMempoolApiRoot } from './mempoolApiBase';

export const PROVIDER_HEALTH_PROBE_TIMEOUT_MS = 10_000;
const PROBE_CONCURRENCY = 4;

function isAbortOrTimeout(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const name = (err as { name?: string }).name ?? '';
  const message = (err as { message?: string }).message ?? '';
  return name === 'AbortError' || /timeout|aborted/i.test(message);
}

export async function probeMempoolApiBase(apiRoot: string): Promise<boolean> {
  const base = (apiRoot || '').replace(/\/+$/, '');
  if (!base) {
    return false;
  }
  const url = `${base}/blocks/tip/hash`;
  const host = normalizeMempoolApiRoot(base) || undefined;
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    PROVIDER_HEALTH_PROBE_TIMEOUT_MS,
  );
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'text/plain, application/json' },
      signal: controller.signal,
    });
    const body = await res.text();
    const ok = res.ok && /^[a-f0-9]{64}$/i.test(body.trim());
    recordMempoolAttempt({
      ok,
      timeout: false,
      status: res.status,
      durationMs: Date.now() - startedAt,
      at: Date.now(),
      host,
    });
    return ok;
  } catch (err) {
    recordMempoolAttempt({
      ok: false,
      timeout: isAbortOrTimeout(err),
      status: 0,
      durationMs: Date.now() - startedAt,
      at: Date.now(),
      host,
    });
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function probeMempoolApiBasesOnce(
  apiRoots: string[],
): Promise<void> {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of apiRoots) {
    const base = (raw || '').replace(/\/+$/, '');
    if (!base || seen.has(base)) {
      continue;
    }
    seen.add(base);
    unique.push(base);
  }
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < unique.length) {
      const base = unique[next];
      next += 1;
      await probeMempoolApiBase(base);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(PROBE_CONCURRENCY, unique.length) },
      () => worker(),
    ),
  );
}

export async function validateMempoolApiBaseReachable(
  apiBase: string,
): Promise<boolean> {
  return probeMempoolApiBase(apiBase);
}

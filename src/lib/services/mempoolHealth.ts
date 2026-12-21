/**
 * Observe-only mempool HTTP quality.
 * MempoolClient records each attempt here. Failover ranks enabled hosts by score.
 */

export type MempoolHealthQuality = 'fine' | 'slow' | 'bad';

export type MempoolAttempt = {
  ok: boolean;
  timeout: boolean;
  status: number;
  durationMs: number;
  at: number;
  host?: string;
};

export type MempoolHealthState = MempoolAttempt & {
  quality: MempoolHealthQuality;
};

export const SLOW_THRESHOLD_MS = 3_000;
export const HEALTH_UI_THROTTLE_MS = 500;
export const HOST_ATTEMPT_WINDOW = 5;

type Subscriber = (state: MempoolHealthState) => void;

const subscribers = new Set<Subscriber>();
let lastState: MempoolHealthState | null = null;
let lastNotifyAt = 0;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
const hostAttempts = new Map<string, MempoolAttempt[]>();

export function qualityFromAttempt(sample: MempoolAttempt): MempoolHealthQuality {
  if (!sample.ok || sample.timeout) {
    return 'bad';
  }
  if (sample.durationMs >= SLOW_THRESHOLD_MS) {
    return 'slow';
  }
  return 'fine';
}

function notify(state: MempoolHealthState): void {
  subscribers.forEach(fn => {
    try {
      fn(state);
    } catch {
      // ignore subscriber errors
    }
  });
}

function scheduleNotify(state: MempoolHealthState): void {
  const now = Date.now();
  if (now - lastNotifyAt >= HEALTH_UI_THROTTLE_MS) {
    lastNotifyAt = now;
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    notify(state);
    return;
  }
  if (pendingTimer) {
    return;
  }
  const wait = HEALTH_UI_THROTTLE_MS - (now - lastNotifyAt);
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    lastNotifyAt = Date.now();
    if (lastState) {
      notify(lastState);
    }
  }, wait);
}

function pushHostAttempt(host: string, sample: MempoolAttempt): void {
  const key = host.replace(/\/+$/, '');
  if (!key) {
    return;
  }
  const prev = hostAttempts.get(key) ?? [];
  const next = [...prev, sample];
  while (next.length > HOST_ATTEMPT_WINDOW) {
    next.shift();
  }
  hostAttempts.set(key, next);
}

export function scoreHost(host: string): number {
  const key = (host || '').replace(/\/+$/, '');
  const samples = hostAttempts.get(key);
  if (!samples || samples.length === 0) {
    return 0;
  }
  let ok = 0;
  let totalLatency = 0;
  let latencyN = 0;
  for (const s of samples) {
    if (s.ok && !s.timeout) {
      ok += 1;
      totalLatency += s.durationMs;
      latencyN += 1;
    }
  }
  if (ok === 0) {
    return -1;
  }
  const successRate = ok / samples.length;
  const avgLatency = latencyN > 0 ? totalLatency / latencyN : SLOW_THRESHOLD_MS;
  const latencyScore = 1 / (1 + avgLatency / 1000);
  return successRate * 10 + latencyScore;
}

export function rankedHosts(enabledHosts: string[]): string[] {
  const withIndex = enabledHosts.map((h, i) => ({
    host: h.replace(/\/+$/, ''),
    i,
    score: scoreHost(h),
  }));
  withIndex.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.i - b.i;
  });
  return withIndex.map(x => x.host);
}

export function getHostQuality(host: string): MempoolHealthQuality | null {
  const key = (host || '').replace(/\/+$/, '');
  const samples = hostAttempts.get(key);
  if (!samples || samples.length === 0) {
    return null;
  }
  return qualityFromAttempt(samples[samples.length - 1]);
}

export function getHostLatestAttempt(host: string): MempoolAttempt | null {
  const key = (host || '').replace(/\/+$/, '');
  const samples = hostAttempts.get(key);
  if (!samples || samples.length === 0) {
    return null;
  }
  return samples[samples.length - 1];
}

export function recordMempoolAttempt(sample: MempoolAttempt): void {
  if (sample.host) {
    pushHostAttempt(sample.host, sample);
  }
  const next: MempoolHealthState = {
    ...sample,
    quality: qualityFromAttempt(sample),
  };
  lastState = next;
  scheduleNotify(next);
}

export function subscribeMempoolHealth(fn: Subscriber): () => void {
  subscribers.add(fn);
  if (lastState) {
    fn(lastState);
  }
  return () => {
    subscribers.delete(fn);
  };
}

export function resetMempoolHealthForTests(): void {
  lastState = null;
  lastNotifyAt = 0;
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  subscribers.clear();
  hostAttempts.clear();
}

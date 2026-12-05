import type { QuotaPoolSummary } from '../core/types.ts';

export const SIDEBAR_POLL_INTERVAL_MS = 3_000;
export const QUICK_CACHE_TTL_MS = 2_000;

export interface QuotaPoolPollerDeps {
  fetchLivePools: (nowMs: number) => Promise<QuotaPoolSummary[]>;
  onPools?: (pools: QuotaPoolSummary[]) => void;
  cacheTtlMs?: number;
  now?: () => number;
}

export function createQuotaPoolPoller(deps: QuotaPoolPollerDeps) {
  const ttlMs = deps.cacheTtlMs ?? QUICK_CACHE_TTL_MS;
  const nowFn = deps.now ?? (() => Date.now());
  let cached: { atMs: number; pools: QuotaPoolSummary[] } = { atMs: 0, pools: [] };
  let inFlight: Promise<QuotaPoolSummary[]> | null = null;

  const seed = (pools: QuotaPoolSummary[], atMs = nowFn()): void => {
    if (pools.length > 0) cached = { atMs, pools };
  };

  const getPools = async (forceFresh = false): Promise<QuotaPoolSummary[]> => {
    const now = nowFn();
    if (!forceFresh && cached.pools.length > 0 && now - cached.atMs < ttlMs) {
      return cached.pools;
    }
    if (inFlight) return inFlight;

    inFlight = (async () => {
      const fetchAt = nowFn();
      try {
        const fresh = await deps.fetchLivePools(fetchAt);
        if (fresh.length > 0) {
          cached = { atMs: fetchAt, pools: fresh };
          return fresh;
        }
      } catch {
        // Keep last good quota pools if LS is temporarily busy
      }
      return cached.pools;
    })();

    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  };

  const tick = async (): Promise<QuotaPoolSummary[]> => {
    const pools = await getPools(true);
    if (pools.length > 0) deps.onPools?.(pools);
    return pools;
  };

  return { getPools, seed, tick };
}

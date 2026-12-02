import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { QuotaPoolSummary, QuotaWindowBucket } from './types.ts';

interface QuotaSample {
  atMs: number;
  remainingPct: number;
}

interface QuotaCacheFile {
  version: 1;
  fetchedAtMs: number;
  pools: QuotaPoolSummary[];
}

function defaultQuotaCachePath(customDataDir?: string): string {
  if (customDataDir) return join(customDataDir, 'quota-cache.json');
  const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
  const dataDir =
    process.env.AGY_USAGE_MONITOR_DATA_DIR || join(geminiDir, 'antigravity', 'plugin_data', 'agy-usage-monitor');
  return join(dataDir, 'quota-cache.json');
}

function adjustResetSec(resetInSeconds: number | null, ageSec: number): number | null {
  if (resetInSeconds === null || !Number.isFinite(resetInSeconds)) return null;
  return Math.max(0, Math.round(resetInSeconds - ageSec));
}

function cloneBucketWithAge(b: QuotaWindowBucket, ageSec: number): QuotaWindowBucket {
  return { ...b, resetInSeconds: adjustResetSec(b.resetInSeconds, ageSec) };
}

export class QuotaVelocityTracker {
  private readonly cachePath: string;
  private readonly windowMs: number;
  private readonly history = new Map<string, QuotaSample[]>();
  private lastPersisted: QuotaCacheFile | null = null;

  constructor(options: { dataDir?: string; windowMs?: number } = {}) {
    this.cachePath = defaultQuotaCachePath(options.dataDir);
    this.windowMs = options.windowMs ?? 15 * 60 * 1000;
    this.lastPersisted = this.loadCache();
  }

  private loadCache(): QuotaCacheFile | null {
    try {
      if (!existsSync(this.cachePath)) return null;
      const parsed = JSON.parse(readFileSync(this.cachePath, 'utf8')) as QuotaCacheFile;
      if (parsed?.version === 1 && Array.isArray(parsed.pools) && Number.isFinite(parsed.fetchedAtMs)) {
        return parsed;
      }
    } catch {
      // Corrupt cache falls back cleanly
    }
    return null;
  }

  private saveCache(fetchedAtMs: number, pools: QuotaPoolSummary[]): void {
    const payload: QuotaCacheFile = { version: 1, fetchedAtMs, pools };
    this.lastPersisted = payload;
    try {
      mkdirSync(dirname(this.cachePath), { recursive: true });
      const tmp = `${this.cachePath}.tmp-${process.pid}`;
      writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      renameSync(tmp, this.cachePath);
    } catch {
      // Cache persistence is best-effort
    }
  }

  private updateVelocity(pool: QuotaPoolSummary, nowMs: number): QuotaPoolSummary {
    const target = pool.fiveHour && !pool.fiveHour.disabled ? pool.fiveHour : pool;
    const pct = target.remainingPct;
    let samples = this.history.get(pool.poolId) ?? [];

    // Clear ring buffer on upward quota reset (> 1% jump)
    const prev = samples.length > 0 ? samples[samples.length - 1] : null;
    if (prev && pct > prev.remainingPct + 1) {
      samples = [];
    }

    samples.push({ atMs: nowMs, remainingPct: pct });
    const cutoff = nowMs - this.windowMs;
    samples = samples.filter((s) => s.atMs >= cutoff);
    this.history.set(pool.poolId, samples);

    let burnRatePctPerHour: number | null = null;
    let exhaustsInSeconds: number | null = null;
    if (samples.length >= 2) {
      const first = samples[0];
      const elapsedHr = (nowMs - first.atMs) / 3_600_000;
      const dropped = first.remainingPct - pct;
      if (elapsedHr > 0 && dropped > 0.05) {
        burnRatePctPerHour = Number((dropped / elapsedHr).toFixed(1));
        if (pct > 0) {
          exhaustsInSeconds = Math.max(0, Math.round((pct / burnRatePctPerHour) * 3600));
        }
      }
    }

    return { ...pool, burnRatePctPerHour, exhaustsInSeconds, staleAgeSeconds: null };
  }

  recordAndEnrich(
    livePools: QuotaPoolSummary[],
    nowMs = Date.now()
  ): { pools: QuotaPoolSummary[]; stale: boolean; fetchedAtMs: number | null } {
    if (livePools.length > 0) {
      const enriched = livePools.map((p) => this.updateVelocity(p, nowMs));
      this.saveCache(nowMs, enriched);
      return { pools: enriched, stale: false, fetchedAtMs: nowMs };
    }

    const cached = this.lastPersisted ?? this.loadCache();
    if (!cached || cached.pools.length === 0) {
      return { pools: [], stale: false, fetchedAtMs: null };
    }

    const ageSec = Math.max(0, Math.round((nowMs - cached.fetchedAtMs) / 1000));
    const stalePools = cached.pools.map((p) => ({
      ...p,
      resetInSeconds: adjustResetSec(p.resetInSeconds, ageSec),
      fiveHour: p.fiveHour ? cloneBucketWithAge(p.fiveHour, ageSec) : null,
      weekly: p.weekly ? cloneBucketWithAge(p.weekly, ageSec) : null,
      buckets: p.buckets.map((b) => cloneBucketWithAge(b, ageSec)),
      burnRatePctPerHour: null,
      exhaustsInSeconds: null,
      staleAgeSeconds: ageSec,
    }));
    return { pools: stalePools, stale: true, fetchedAtMs: cached.fetchedAtMs };
  }
}

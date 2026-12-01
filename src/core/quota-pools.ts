import type { ClientModelConfigLike } from './pricing.ts';
import type { QuotaPoolSummary } from './types.ts';

const FIVE_HOURS_SEC = 5 * 3600;
const SEVEN_DAYS_SEC = 7 * 24 * 3600;

interface PoolBucket {
  poolId: string;
  label: string;
  remainingPct: number;
  resetTimeIso: string | null;
  resetInSeconds: number | null;
  models: Set<string>;
}

function classifyPool(
  modelId: string,
  label: string,
  resetInSeconds: number | null
): { poolId: string; label: string } {
  const id = `${modelId} ${label}`.toLowerCase();
  if (id.includes('orchestrator') && (resetInSeconds === null || resetInSeconds <= FIVE_HOURS_SEC)) {
    return { poolId: 'gemini-4', label: 'Gemini 4' };
  }
  if (id.includes('argon')) {
    return { poolId: 'gemini-4-argon', label: 'Gemini 4 Argon' };
  }
  if (id.includes('gemini') || id.includes('orchestrator')) {
    return { poolId: 'gemini-4', label: 'Gemini 4' };
  }
  if (id.includes('claude') || id.includes('gpt') || id.includes('opus') || id.includes('sonnet')) {
    return { poolId: 'claude-gpt', label: 'Claude & GPT' };
  }
  const fallback = label.split(/\s+\(/)[0]?.trim() || modelId || 'Other';
  return { poolId: fallback.toLowerCase().replace(/[^a-z0-9]+/g, '-'), label: fallback };
}

function clampPct(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

export function buildQuotaPools(
  configs: ClientModelConfigLike[] = [],
  nowMs = Date.now()
): QuotaPoolSummary[] {
  const buckets = new Map<string, PoolBucket>();

  for (const cfg of configs) {
    const q = cfg?.quotaInfo;
    if (!q || typeof q.remainingFraction !== 'number' || !Number.isFinite(q.remainingFraction)) {
      continue;
    }
    const modelId = String(cfg.modelId || cfg.modelOrAlias?.model || '').trim();
    const modelLabel = String(cfg.label || modelId || 'Unknown').trim();

    const remainingPct = clampPct(q.remainingFraction * 100);
    const resetTimeIso = typeof q.resetTime === 'string' && q.resetTime.trim() ? q.resetTime.trim() : null;
    const resetMs = resetTimeIso ? Date.parse(resetTimeIso) : NaN;
    const resetInSeconds =
      Number.isFinite(resetMs) && resetMs > 0 ? Math.max(0, Math.round((resetMs - nowMs) / 1000)) : null;

    const { poolId, label } = classifyPool(modelId, modelLabel, resetInSeconds);

    const existing = buckets.get(poolId);
    if (!existing) {
      buckets.set(poolId, {
        poolId,
        label,
        remainingPct,
        resetTimeIso,
        resetInSeconds,
        models: new Set([modelLabel]),
      });
    } else {
      existing.models.add(modelLabel);
      if (remainingPct < existing.remainingPct) {
        existing.remainingPct = remainingPct;
      }
      if (resetInSeconds !== null && (existing.resetInSeconds === null || resetInSeconds < existing.resetInSeconds)) {
        existing.resetInSeconds = resetInSeconds;
        existing.resetTimeIso = resetTimeIso;
      }
    }
  }

  const argon = buckets.get('gemini-4-argon');
  const gemini = buckets.get('gemini-4');
  if (
    argon &&
    gemini &&
    Math.abs(argon.remainingPct - gemini.remainingPct) <= 0.01 &&
    argon.resetTimeIso === gemini.resetTimeIso &&
    (argon.resetInSeconds === null || argon.resetInSeconds <= FIVE_HOURS_SEC)
  ) {
    for (const m of argon.models) gemini.models.add(m);
    buckets.delete('gemini-4-argon');
  }

  const out: QuotaPoolSummary[] = [];
  for (const b of buckets.values()) {
    const windowDurationSec =
      b.resetInSeconds !== null && b.resetInSeconds > FIVE_HOURS_SEC ? SEVEN_DAYS_SEC : FIVE_HOURS_SEC;
    const expectedRemainingPct =
      b.resetInSeconds !== null
        ? Number(clampPct((b.resetInSeconds / windowDurationSec) * 100).toFixed(1))
        : null;
    const remainingRounded = Number(b.remainingPct.toFixed(1));
    const paceDeltaPct =
      expectedRemainingPct !== null
        ? Number((remainingRounded - expectedRemainingPct).toFixed(1))
        : null;

    out.push({
      poolId: b.poolId,
      label: b.label,
      remainingPct: remainingRounded,
      resetTimeIso: b.resetTimeIso,
      resetInSeconds: b.resetInSeconds,
      windowDurationSec,
      expectedRemainingPct,
      paceDeltaPct,
      models: Array.from(b.models),
    });
  }

  out.sort((a, b) => a.remainingPct - b.remainingPct || a.label.localeCompare(b.label));
  return out;
}

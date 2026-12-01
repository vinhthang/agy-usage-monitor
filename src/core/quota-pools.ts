import type { QuotaSummaryBucketRaw, UserQuotaSummaryResponse } from './ls-client.ts';
import type { ClientModelConfigLike } from './pricing.ts';
import type { QuotaPoolSummary, QuotaWindowBucket } from './types.ts';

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
  modelIdOrGroup: string,
  label: string,
  resetInSeconds: number | null
): { poolId: string; label: string } {
  const id = `${modelIdOrGroup} ${label}`.toLowerCase();
  if (id.includes('gemini') || id.includes('orchestrator')) {
    if (resetInSeconds !== null && resetInSeconds > FIVE_HOURS_SEC) {
      return { poolId: 'gemini-4-weekly', label: 'Gemini 4 (Weekly)' };
    }
    return { poolId: 'gemini-4', label: 'Gemini 4' };
  }
  if (id.includes('claude') || id.includes('gpt') || id.includes('opus') || id.includes('sonnet') || id.includes('3p')) {
    return { poolId: 'claude-gpt', label: 'Claude & GPT' };
  }
  const fallback = label.split(/\s+\(/)[0]?.trim() || modelIdOrGroup || 'Other';
  return { poolId: fallback.toLowerCase().replace(/[^a-z0-9]+/g, '-'), label: fallback };
}

function clampPct(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

function buildWindowBucket(params: {
  bucketId: string;
  window: '5h' | 'weekly';
  remainingPct: number;
  disabled: boolean;
  description: string;
  resetTimeIso: string | null;
  resetInSeconds: number | null;
}): QuotaWindowBucket {
  const windowDurationSec = params.window === 'weekly' ? SEVEN_DAYS_SEC : FIVE_HOURS_SEC;
  const expectedRemainingPct =
    !params.disabled && params.resetInSeconds !== null
      ? Number(clampPct((params.resetInSeconds / windowDurationSec) * 100).toFixed(1))
      : null;
  const remainingRounded = Number(clampPct(params.remainingPct).toFixed(1));
  const paceDeltaPct =
    !params.disabled && expectedRemainingPct !== null
      ? Number((remainingRounded - expectedRemainingPct).toFixed(1))
      : null;

  return {
    bucketId: params.bucketId,
    window: params.window,
    label: params.window === 'weekly' ? 'Weekly' : '5-Hour',
    remainingPct: remainingRounded,
    disabled: params.disabled,
    description: params.description,
    resetTimeIso: params.resetTimeIso,
    resetInSeconds: params.resetInSeconds,
    windowDurationSec,
    expectedRemainingPct,
    paceDeltaPct,
  };
}

function parseSummaryBucket(raw: QuotaSummaryBucketRaw, nowMs: number): QuotaWindowBucket | null {
  const bucketId = String(raw?.bucketId || '').trim() || 'unknown';
  const disabled = raw?.disabled === true;
  const resetTimeIso =
    typeof raw?.resetTime === 'string' && raw.resetTime.trim() ? raw.resetTime.trim() : null;
  const resetMs = resetTimeIso ? Date.parse(resetTimeIso) : NaN;
  const resetInSeconds =
    Number.isFinite(resetMs) && resetMs > 0 ? Math.max(0, Math.round((resetMs - nowMs) / 1000)) : null;

  let remainingFraction: number | null = null;
  if (typeof raw?.remainingFraction === 'number' && Number.isFinite(raw.remainingFraction)) {
    remainingFraction = raw.remainingFraction;
  } else if (!disabled && Number.isFinite(resetMs) && resetMs > nowMs) {
    // Proto3 omits default 0.0 when a bucket is exhausted with an active resetTime
    remainingFraction = 0;
  } else if (disabled) {
    remainingFraction = 1;
  }
  if (remainingFraction === null) return null;

  const rawWin = String(raw?.window || '').toLowerCase();
  const isWeekly =
    rawWin.includes('week') ||
    bucketId.toLowerCase().includes('weekly') ||
    (resetInSeconds !== null && resetInSeconds > FIVE_HOURS_SEC);

  return buildWindowBucket({
    bucketId,
    window: isWeekly ? 'weekly' : '5h',
    remainingPct: remainingFraction * 100,
    disabled,
    description: String(raw?.description || '').trim(),
    resetTimeIso,
    resetInSeconds,
  });
}

function parseGroupModels(description: string): string[] {
  const clean = String(description || '')
    .replace(/^Models within this group:\s*/i, '')
    .trim();
  if (!clean) return [];
  return clean
    .split(',')
    .map((s) => s.trim())
    .filter((m) => m && !/argon/i.test(m));
}

export function buildQuotaPoolsFromSummary(
  rawSummary: UserQuotaSummaryResponse | null | undefined,
  nowMs = Date.now()
): QuotaPoolSummary[] {
  const groups = rawSummary?.response?.groups;
  if (!Array.isArray(groups) || groups.length === 0) return [];

  const out: QuotaPoolSummary[] = [];
  for (const grp of groups) {
    const rawName = String(grp?.displayName || '').trim();
    const rawBuckets = Array.isArray(grp?.buckets) ? grp.buckets : [];
    const parsedBuckets = rawBuckets
      .map((b) => parseSummaryBucket(b, nowMs))
      .filter((b): b is QuotaWindowBucket => b !== null);
    if (parsedBuckets.length === 0) continue;

    const fiveHour = parsedBuckets.find((b) => b.window === '5h') || null;
    const weekly = parsedBuckets.find((b) => b.window === 'weekly') || null;
    const ordered = [fiveHour, weekly].filter((b): b is QuotaWindowBucket => b !== null);
    const active = ordered.filter((b) => !b.disabled);
    const tightest =
      (active.length > 0 ? active : ordered)
        .slice()
        .sort((a, b) => a.remainingPct - b.remainingPct)[0];

    const { poolId, label } = classifyPool(rawName, rawName, null);
    out.push({
      poolId,
      label,
      remainingPct: tightest.remainingPct,
      resetTimeIso: tightest.resetTimeIso,
      resetInSeconds: tightest.resetInSeconds,
      windowDurationSec: tightest.windowDurationSec,
      expectedRemainingPct: tightest.expectedRemainingPct,
      paceDeltaPct: tightest.paceDeltaPct,
      fiveHour,
      weekly,
      buckets: ordered,
      models: parseGroupModels(String(grp?.description || '')),
    });
  }

  out.sort((a, b) => a.remainingPct - b.remainingPct || a.label.localeCompare(b.label));
  return out;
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

  const out: QuotaPoolSummary[] = [];
  for (const b of buckets.values()) {
    const win: '5h' | 'weekly' =
      b.resetInSeconds !== null && b.resetInSeconds > FIVE_HOURS_SEC ? 'weekly' : '5h';
    const wb = buildWindowBucket({
      bucketId: `${b.poolId}-${win}`,
      window: win,
      remainingPct: b.remainingPct,
      disabled: false,
      description: '',
      resetTimeIso: b.resetTimeIso,
      resetInSeconds: b.resetInSeconds,
    });

    out.push({
      poolId: b.poolId,
      label: b.label,
      remainingPct: wb.remainingPct,
      resetTimeIso: wb.resetTimeIso,
      resetInSeconds: wb.resetInSeconds,
      windowDurationSec: wb.windowDurationSec,
      expectedRemainingPct: wb.expectedRemainingPct,
      paceDeltaPct: wb.paceDeltaPct,
      fiveHour: win === '5h' ? wb : null,
      weekly: win === 'weekly' ? wb : null,
      buckets: [wb],
      models: Array.from(b.models),
    });
  }

  out.sort((a, b) => a.remainingPct - b.remainingPct || a.label.localeCompare(b.label));
  return out;
}

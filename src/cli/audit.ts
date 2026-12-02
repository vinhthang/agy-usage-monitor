import { buildAnalyticsSummary } from '../core/analytics.ts';
import { findModelPricing, resolveEffectiveTierRate } from '../core/pricing.ts';
import { SqliteTrajectoryLedger } from '../core/sqlite-ledger.ts';
import { fmtTokens, fmtUsd } from '../ui/format.ts';

export interface AuditReport {
  sessionsScanned: number;
  totalTokens: number;
  overallCacheHitPct: number;
  totalCostUsd: number;
  cacheSavingsUsd: number;
  coldCachePenaltyUsd: number;
  firstEditSampleCount: number;
  firstEditP50: number | null;
  firstEditP90: number | null;
  topModels: Array<{ label: string; tokens: number; costUsd: number }>;
  topSessions: Array<{ title: string; tokens: number; costUsd: number }>;
}

function nearestRankPercentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

export function buildAuditReport(options: {
  dbPath?: string;
  brainDir?: string;
  dataDir?: string;
  nowMs?: number;
} = {}): AuditReport {
  const nowMs = options.nowMs ?? Date.now();
  const ledger = new SqliteTrajectoryLedger({
    dbPath: options.dbPath,
    brainDir: options.brainDir,
    dataDir: options.dataDir,
  });
  const { roots, allById } = ledger.listSessions();
  const analytics = buildAnalyticsSummary(roots, allById, 'all', nowMs);

  const firstEditSamples: number[] = [];
  let coldCachePenaltyUsd = 0;

  for (const rec of allById.values()) {
    if (typeof rec.firstEditContextTokens === 'number' && rec.firstEditContextTokens > 0) {
      firstEditSamples.push(rec.firstEditContextTokens);
    }
    if (rec.byModel && Object.keys(rec.byModel).length > 0) {
      for (const m of Object.values(rec.byModel)) {
        const rate = findModelPricing(m.modelId);
        if (rate && m.uncachedInputTokens > 0) {
          const tier = resolveEffectiveTierRate(rate, rec.latestContextTokens);
          coldCachePenaltyUsd += (m.uncachedInputTokens / 1_000_000) * Math.max(0, tier.input - tier.cacheRead);
        }
      }
    } else if (rec.totalUncachedInputTokens > 0) {
      const rate = findModelPricing(rec.primaryModelId);
      if (rate) {
        const tier = resolveEffectiveTierRate(rate, rec.latestContextTokens);
        coldCachePenaltyUsd +=
          (rec.totalUncachedInputTokens / 1_000_000) * Math.max(0, tier.input - tier.cacheRead);
      }
    }
  }

  firstEditSamples.sort((a, b) => a - b);

  return {
    sessionsScanned: analytics.sessionCount,
    totalTokens: analytics.totalTokens,
    overallCacheHitPct: Number(analytics.overallCacheHitPct.toFixed(1)),
    totalCostUsd: analytics.totalCostUsd,
    cacheSavingsUsd: analytics.cacheSavingsUsd,
    coldCachePenaltyUsd: Number(coldCachePenaltyUsd.toFixed(4)),
    firstEditSampleCount: firstEditSamples.length,
    firstEditP50: nearestRankPercentile(firstEditSamples, 0.5),
    firstEditP90: nearestRankPercentile(firstEditSamples, 0.9),
    topModels: analytics.topModels.slice(0, 5).map((m) => ({
      label: m.label,
      tokens: m.tokens,
      costUsd: m.costUsd,
    })),
    topSessions: analytics.topSessions.slice(0, 5).map((s) => ({
      title: s.label,
      tokens: s.tokens,
      costUsd: s.costUsd,
    })),
  };
}

export function formatAuditReportText(r: AuditReport): string {
  const lines = [
    'AGY Usage Monitor — Offline Burn Audit',
    `Sessions: ${r.sessionsScanned} | Tokens: ${fmtTokens(r.totalTokens)} | Cache Hit: ${r.overallCacheHitPct.toFixed(1)}%`,
    `Est. API Cost: ${fmtUsd(r.totalCostUsd)} | Cache Saved: ${fmtUsd(r.cacheSavingsUsd)} | Uncached Overhead: ${fmtUsd(r.coldCachePenaltyUsd)}`,
    `First-Edit Context (${r.firstEditSampleCount} samples): P50=${r.firstEditP50 !== null ? fmtTokens(r.firstEditP50) : '—'} | P90=${r.firstEditP90 !== null ? fmtTokens(r.firstEditP90) : '—'}`,
  ];
  if (r.topModels.length > 0) {
    lines.push('Top Models:');
    for (const m of r.topModels) lines.push(`  - ${m.label}: ${fmtTokens(m.tokens)} (${fmtUsd(m.costUsd)})`);
  }
  if (r.topSessions.length > 0) {
    lines.push('Top Sessions:');
    for (const s of r.topSessions) lines.push(`  - ${s.title}: ${fmtTokens(s.tokens)} (${fmtUsd(s.costUsd)})`);
  }
  return lines.join('\n');
}

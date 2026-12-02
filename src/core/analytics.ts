import { fmtDurationSec } from '../ui/format.ts';
import { toLocalDateKey } from './step-metrics.ts';
import type {
  AnalyticsSummary,
  DailySeriesPoint,
  DashboardSnapshot,
  HistoryRange,
  RankedUsageRow,
  SessionSummaryRecord,
} from './types.ts';

export function normalizeRange(raw?: string): HistoryRange {
  if (raw === '1d' || raw === '7d' || raw === '14d' || raw === '30d' || raw === 'all') return raw;
  return '7d';
}

function rangeCutoffMs(range: HistoryRange, nowMs: number): number {
  const days = range === '1d' ? 1 : range === '7d' ? 7 : range === '14d' ? 14 : range === '30d' ? 30 : 0;
  return days > 0 ? nowMs - days * 24 * 3600 * 1000 : 0;
}

function addRankedRow(
  map: Map<string, RankedUsageRow>,
  key: string,
  label: string,
  tokens: number,
  cacheReadTokens: number,
  costUsd: number,
  count: number
): void {
  const prev = map.get(key) ?? { key, label, tokens: 0, cacheReadTokens: 0, costUsd: 0, count: 0 };
  prev.tokens += tokens;
  prev.cacheReadTokens += cacheReadTokens;
  prev.costUsd += costUsd;
  prev.count += count;
  map.set(key, prev);
}

function addDailyPoint(
  target: Map<string, DailySeriesPoint>,
  dateKey: string,
  uncached: number,
  cached: number,
  out: number,
  cost: number
): void {
  const prev = target.get(dateKey) || {
    dateKey,
    tokens: 0,
    uncachedInputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    sessions: 0,
  };
  prev.tokens += uncached + cached + out;
  prev.uncachedInputTokens += uncached;
  prev.cacheReadTokens += cached;
  prev.outputTokens += out;
  prev.costUsd += cost;
  prev.sessions += 1;
  target.set(dateKey, prev);
}

export function buildAnalyticsSummary(
  roots: SessionSummaryRecord[],
  allById: Map<string, SessionSummaryRecord>,
  range: HistoryRange,
  nowMs: number
): AnalyticsSummary {
  const cutoff = rangeCutoffMs(range, nowMs);
  const heatmapCutoff = nowMs - 90 * 24 * 3600 * 1000;
  const minDailyKey = cutoff > 0 ? toLocalDateKey(cutoff) : '';
  const minHeatmapKey = toLocalDateKey(heatmapCutoff);

  let totalTokens = 0;
  let totalUncachedInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;
  let cacheSavingsUsd = 0;
  let sessionCount = 0;

  const dailyMap = new Map<string, DailySeriesPoint>();
  const heatmapMap = new Map<string, DailySeriesPoint>();
  const modelMap = new Map<string, RankedUsageRow>();
  const workspaceMap = new Map<string, RankedUsageRow>();
  const sessionRows: RankedUsageRow[] = [];

  for (const root of roots) {
    const members = [
      root,
      ...root.childIds.map((id) => allById.get(id)).filter((x): x is SessionSummaryRecord => Boolean(x)),
    ];
    let sessUncached = 0;
    let sessCached = 0;
    let sessOut = 0;
    let sessCost = 0;
    let sessSaved = 0;
    const sessModels = new Map<string, { label: string; tok: number; cached: number; cost: number; steps: number }>();
    const sessDates = new Map<string, { uncached: number; cached: number; out: number; cost: number }>();
    for (const m of members) {
      sessUncached += m.totalUncachedInputTokens;
      sessCached += m.totalCacheReadTokens;
      sessOut += m.totalOutputTokens;
      sessCost += m.totalCostUsd ?? 0;
      sessSaved += m.totalCacheSavedUsd ?? 0;
      if (m.byModel && Object.keys(m.byModel).length > 0) {
        for (const s of Object.values(m.byModel)) {
          const prev = sessModels.get(s.modelId) || { label: s.label, tok: 0, cached: 0, cost: 0, steps: 0 };
          prev.tok += s.uncachedInputTokens + s.cacheReadTokens + s.outputTokens;
          prev.cached += s.cacheReadTokens;
          prev.cost += s.costUsd;
          prev.steps += s.steps;
          sessModels.set(s.modelId, prev);
        }
      } else {
        const mTok = m.totalUncachedInputTokens + m.totalCacheReadTokens + m.totalOutputTokens;
        if (mTok > 0) {
          const mk = m.primaryModelId || 'unknown';
          const prev = sessModels.get(mk) || { label: m.primaryModelLabel || mk, tok: 0, cached: 0, cost: 0, steps: 0 };
          prev.tok += mTok;
          prev.cached += m.totalCacheReadTokens;
          prev.cost += m.totalCostUsd ?? 0;
          prev.steps += m.stepCount;
          sessModels.set(mk, prev);
        }
      }
      if (m.byDate && Object.keys(m.byDate).length > 0) {
        for (const d of Object.values(m.byDate)) {
          const prev = sessDates.get(d.dateKey) || { uncached: 0, cached: 0, out: 0, cost: 0 };
          prev.uncached += d.uncachedInputTokens;
          prev.cached += d.cacheReadTokens;
          prev.out += d.outputTokens;
          prev.cost += d.costUsd;
          sessDates.set(d.dateKey, prev);
        }
      }
    }
    const sessTok = sessUncached + sessCached + sessOut;

    if (root.lastModifiedMs >= heatmapCutoff && sessTok > 0) {
      if (sessDates.size > 0) {
        for (const [dk, d] of sessDates.entries()) {
          if (dk >= minHeatmapKey) addDailyPoint(heatmapMap, dk, d.uncached, d.cached, d.out, d.cost);
        }
      } else {
        addDailyPoint(heatmapMap, toLocalDateKey(root.lastModifiedMs), sessUncached, sessCached, sessOut, sessCost);
      }
    }
    if (root.lastModifiedMs < cutoff) continue;

    let inUncached = sessUncached;
    let inCached = sessCached;
    let inOut = sessOut;
    let inCost = sessCost;
    if (sessDates.size > 0 && minDailyKey) {
      inUncached = 0;
      inCached = 0;
      inOut = 0;
      inCost = 0;
      for (const [dk, d] of sessDates.entries()) {
        if (dk >= minDailyKey) {
          inUncached += d.uncached;
          inCached += d.cached;
          inOut += d.out;
          inCost += d.cost;
          addDailyPoint(dailyMap, dk, d.uncached, d.cached, d.out, d.cost);
        }
      }
    } else if (root.lastModifiedMs > 0) {
      addDailyPoint(dailyMap, toLocalDateKey(root.lastModifiedMs), sessUncached, sessCached, sessOut, sessCost);
    }

    const inTok = inUncached + inCached + inOut;
    if (sessDates.size > 0 && minDailyKey && inTok <= 0 && sessTok > 0) continue;
    const ratio = sessTok > 0 ? inTok / sessTok : 1;

    sessionCount += 1;
    totalUncachedInputTokens += inUncached;
    totalCacheReadTokens += inCached;
    totalOutputTokens += inOut;
    totalTokens += inTok;
    totalCostUsd += inCost;
    cacheSavingsUsd += sessSaved * ratio;

    if (sessModels.size > 0) {
      for (const [mk, mv] of sessModels.entries()) {
        addRankedRow(
          modelMap,
          mk,
          mv.label,
          Math.round(mv.tok * ratio),
          Math.round(mv.cached * ratio),
          mv.cost * ratio,
          1
        );
      }
    } else {
      const mk = root.primaryModelId || 'unknown';
      addRankedRow(modelMap, mk, root.primaryModelLabel || mk, inTok, inCached, inCost, 1);
    }
    addRankedRow(workspaceMap, root.workspace || '(no workspace)', root.workspace || '(no workspace)', inTok, inCached, inCost, 1);

    if (inTok > 0) {
      sessionRows.push({
        key: root.conversationId,
        label: root.title,
        tokens: inTok,
        cacheReadTokens: inCached,
        costUsd: inCost,
        count: root.stepCount,
      });
    }
  }

  const totalCtx = totalUncachedInputTokens + totalCacheReadTokens;
  const overallCacheHitPct = totalCtx > 0 ? (totalCacheReadTokens / totalCtx) * 100 : 0;

  return {
    range,
    totalTokens,
    totalUncachedInputTokens,
    totalCacheReadTokens,
    totalOutputTokens,
    totalCostUsd,
    cacheSavingsUsd,
    overallCacheHitPct,
    sessionCount,
    dailySeries: Array.from(dailyMap.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
    heatmapDays: Array.from(heatmapMap.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
    topModels: Array.from(modelMap.values()).sort((a, b) => b.tokens - a.tokens).slice(0, 10),
    topWorkspaces: Array.from(workspaceMap.values()).sort((a, b) => b.tokens - a.tokens).slice(0, 10),
    topSessions: sessionRows.sort((a, b) => b.tokens - a.tokens).slice(0, 10),
  };
}

export function exportSessionMarkdown(snapshot: DashboardSnapshot): string {
  const lines: string[] = [];
  const s = snapshot.activeSession;
  lines.push('# AGY Usage Monitor Report');
  lines.push(`Generated: ${new Date(snapshot.generatedAtMs).toISOString()}`);
  lines.push('');

  if (s) {
    lines.push(`## Active Session: ${s.title}`);
    lines.push(`- Conversation ID: \`${s.conversationId}\``);
    lines.push(`- Model: ${s.primaryModelLabel} | Workspace: ${s.workspace || 'N/A'}`);
    lines.push(
      `- Avg Speed: ${s.avgTps !== null ? `${s.avgTps.toFixed(1)} tok/s` : 'N/A'} | Avg TTFT: ${s.avgTtftMs !== null ? `${Math.round(s.avgTtftMs)} ms` : 'N/A'}`
    );
    lines.push(
      `- Tokens: uncached=${s.totalUncachedInputTokens}, cache_read=${s.totalCacheReadTokens}, output=${s.totalOutputTokens}`
    );
    lines.push(
      `- Latest Context: ${s.latestContextTokens} (${s.latestCacheHitPct !== null ? `${s.latestCacheHitPct.toFixed(1)}% cached` : 'N/A'})`
    );
    const savedSuffix =
      s.totalCacheSavedUsd && s.totalCacheSavedUsd > 0 ? ` (saved $${s.totalCacheSavedUsd.toFixed(2)} via cache)` : '';
    lines.push(`- Estimated Cost: ${s.totalCostUsd !== null ? `$${s.totalCostUsd.toFixed(4)}` : 'Unknown pricing'}${savedSuffix}`);
    lines.push('');
  }

  if (snapshot.quotaPools.length > 0) {
    lines.push('## Quota Pools');
    for (const q of snapshot.quotaPools) {
      const parts: string[] = [];
      if (q.fiveHour) {
        if (q.fiveHour.disabled) {
          parts.push('5h paused (weekly exhausted)');
        } else {
          const winLbl = q.fiveHour.resetInSeconds !== null ? fmtDurationSec(q.fiveHour.resetInSeconds) : '5h';
          parts.push(`${winLbl} ${q.fiveHour.remainingPct}%`);
        }
      }
      if (q.weekly) {
        parts.push(`Weekly ${q.weekly.remainingPct}%`);
      }
      if (parts.length === 0) {
        parts.push(`${q.remainingPct}% remaining`);
      }
      lines.push(`- **${q.label}**: ${parts.join(' | ')}`);
    }
    lines.push('');
  }

  lines.push('## Safety Monitor');
  lines.push(
    `- Tool safety checks: ${snapshot.safety.toolSafetyChecks} (${snapshot.safety.toolSafetyTriggered} triggered) | Heavy risk runs: ${snapshot.safety.heavyRiskRuns} | HTTP 429: ${snapshot.safety.rateLimit429Count}`
  );
  return lines.join('\n');
}

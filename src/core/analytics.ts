import { fmtDurationSec } from '../ui/format.ts';
import type {
  AnalyticsSummary,
  DailySeriesPoint,
  DashboardSnapshot,
  HistoryRange,
  RankedUsageRow,
  SessionSummaryRecord,
} from './types.ts';

export function normalizeRange(raw?: string): HistoryRange {
  if (raw === '1d' || raw === '7d' || raw === '14d' || raw === '30d' || raw === 'all') {
    return raw;
  }
  return '7d';
}

function rangeCutoffMs(range: HistoryRange, nowMs: number): number {
  if (range === '1d') return nowMs - 24 * 3600 * 1000;
  if (range === '7d') return nowMs - 7 * 24 * 3600 * 1000;
  if (range === '14d') return nowMs - 14 * 24 * 3600 * 1000;
  if (range === '30d') return nowMs - 30 * 24 * 3600 * 1000;
  return 0;
}

function toDateKey(ms: number): string {
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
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
    for (const m of members) {
      sessUncached += m.totalUncachedInputTokens;
      sessCached += m.totalCacheReadTokens;
      sessOut += m.totalOutputTokens;
      sessCost += m.totalCostUsd ?? 0;
      sessSaved += m.totalCacheSavedUsd ?? 0;
    }
    const sessTok = sessUncached + sessCached + sessOut;

    if (root.lastModifiedMs >= heatmapCutoff && sessTok > 0) {
      addDailyPoint(heatmapMap, toDateKey(root.lastModifiedMs), sessUncached, sessCached, sessOut, sessCost);
    }
    if (root.lastModifiedMs < cutoff) continue;

    sessionCount += 1;
    totalUncachedInputTokens += sessUncached;
    totalCacheReadTokens += sessCached;
    totalOutputTokens += sessOut;
    totalTokens += sessTok;
    totalCostUsd += sessCost;
    cacheSavingsUsd += sessSaved;

    if (root.lastModifiedMs > 0) {
      addDailyPoint(dailyMap, toDateKey(root.lastModifiedMs), sessUncached, sessCached, sessOut, sessCost);
    }

    const modelKey = root.primaryModelId || 'unknown';
    const mPrev = modelMap.get(modelKey) || {
      key: modelKey,
      label: root.primaryModelLabel || modelKey,
      tokens: 0,
      cacheReadTokens: 0,
      costUsd: 0,
      count: 0,
    };
    mPrev.tokens += sessTok;
    mPrev.cacheReadTokens += sessCached;
    mPrev.costUsd += sessCost;
    mPrev.count += 1;
    modelMap.set(modelKey, mPrev);

    const wsKey = root.workspace || '(no workspace)';
    const wPrev = workspaceMap.get(wsKey) || {
      key: wsKey,
      label: wsKey,
      tokens: 0,
      cacheReadTokens: 0,
      costUsd: 0,
      count: 0,
    };
    wPrev.tokens += sessTok;
    wPrev.cacheReadTokens += sessCached;
    wPrev.costUsd += sessCost;
    wPrev.count += 1;
    workspaceMap.set(wsKey, wPrev);

    if (sessTok > 0) {
      sessionRows.push({
        key: root.conversationId,
        label: root.title,
        tokens: sessTok,
        cacheReadTokens: sessCached,
        costUsd: sessCost,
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

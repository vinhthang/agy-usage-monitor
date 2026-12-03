import type { AnomalyFlag, DashboardSnapshot, HistoryRange, QuotaWindowBucket, StepMetricsRow } from '../core/types.ts';
import { renderDailyBarChart, renderHeatmap90d } from './charts.ts';
import { renderContextXRayAndAdvisor } from './context-view.ts';
import {
  esc,
  fmtDurationSec,
  fmtInt,
  fmtTime,
  fmtTokens,
  fmtUsd,
  formatAnomalyLabel,
  formatPaceBadge,
  formatQuotaHeadline,
  formatSafetyMonitorName,
  formatSafetyOutcomeBadge,
} from './format.ts';

export interface ViewState {
  range: HistoryRange;
  stepSearch: string;
  stepFilter: 'all' | 'anomalies' | AnomalyFlag;
  sortKey: 'stepIndex' | 'contextTokens' | 'cacheHitPct' | 'ttftMs' | 'tps' | 'cost';
  sortDesc: boolean;
}

function renderQuotaBucketRow(b: QuotaWindowBucket): string {
  const title = b.window === 'weekly' ? 'Weekly Limit' : '5-Hour Limit';
  if (b.disabled) {
    return `<div class="quota-subrow muted"><span>${title}</span><span>Paused (weekly limit reached)</span></div>`;
  }
  const cls = b.remainingPct <= 15 ? 'bad' : b.remainingPct <= 35 ? 'warn' : '';
  const pace = b.remainingPct <= 0 ? null : formatPaceBadge(b.paceDeltaPct);
  const badgeHtml =
    b.remainingPct <= 0
      ? ' <span class="badge bad">Exhausted</span>'
      : pace
        ? ` <span class="badge ${pace.cls}" title="${esc(pace.tooltip)}">${esc(pace.label)}</span>`
        : '';
  const tick =
    b.expectedRemainingPct !== null
      ? `<div class="pace-tick" style="left:${b.expectedRemainingPct}%" title="Linear even-pace target: ${b.expectedRemainingPct}% remaining"></div>`
      : '';
  return `<div class="quota-bucket">
    <div class="quota-subrow">
      <span>${title}</span>
      <span class="muted">${b.remainingPct}% remaining · resets in ${esc(fmtDurationSec(b.resetInSeconds))}${badgeHtml}</span>
    </div>
    <div class="quota-bar-wrap">
      <div class="quota-bar-fill ${cls}" style="width:${b.remainingPct}%"></div>
      ${tick}
    </div>
  </div>`;
}

export function renderBrandQuotaPills(snap: DashboardSnapshot): string {
  const h = formatQuotaHeadline(snap.quotaPools, snap.activeSession?.primaryModelId);
  if (!h.text) return '';
  const pill = (label: string, pct: number | null) => {
    if (pct === null) return '';
    const cls = pct <= 15 ? 'bad' : pct <= 35 ? 'warn' : 'ok';
    return `<span class="badge ${cls}">${esc(label)} ${pct}%</span>`;
  };
  const pills = `${pill(h.fiveHourLabel, h.fiveHourPct)}${pill(h.weeklyLabel, h.weeklyPct)}`;
  return pills || `<span class="badge">${esc(h.text)}</span>`;
}

export function renderOverview(snap: DashboardSnapshot): string {
  const s = snap.activeSession;
  const headline = formatQuotaHeadline(snap.quotaPools, s?.primaryModelId);
  const exhaustedOther = snap.quotaPools.find(
    (q) => q.label !== headline.poolLabel && q.remainingPct <= 0
  );
  const otherWk =
    exhaustedOther?.weekly?.resetInSeconds !== null && exhaustedOther?.weekly?.resetInSeconds !== undefined
      ? fmtDurationSec(exhaustedOther.weekly.resetInSeconds)
      : 'Wk';
  const quotaSub = exhaustedOther ? `${headline.poolLabel} · ${exhaustedOther.label}: ${otherWk} 0%` : headline.poolLabel;
  const totTok = s ? s.totalUncachedInputTokens + s.totalCacheReadTokens + s.totalOutputTokens : 0;
  const ctxCached = s?.latestCacheHitPct ?? 0;
  const ctxUncached = s && s.latestContextTokens > 0 && s.latestCacheHitPct !== null
    ? Math.max(0, 100 - s.latestCacheHitPct)
    : 0;

  const quotasHtml = snap.quotaPools.length
    ? snap.quotaPools
        .map((q) => {
          const rows = q.buckets.length
            ? q.buckets.map(renderQuotaBucketRow).join('')
            : `<div class="quota-subrow"><span>${q.remainingPct}% remaining · resets in ${esc(fmtDurationSec(q.resetInSeconds))}</span></div>`;
          const extras: string[] = [];
          if (q.staleAgeSeconds !== null && q.staleAgeSeconds !== undefined) {
            extras.push(`<span class="badge warn">Stale · ${esc(fmtDurationSec(q.staleAgeSeconds))} ago</span>`);
          }
          const activeReset = (q.fiveHour && !q.fiveHour.disabled ? q.fiveHour.resetInSeconds : null) ?? q.resetInSeconds;
          if (
            q.exhaustsInSeconds !== null &&
            q.exhaustsInSeconds !== undefined &&
            q.remainingPct > 0 &&
            (activeReset === null || q.exhaustsInSeconds <= activeReset)
          ) {
            extras.push(`<span class="badge warn">Depletes ~${esc(fmtDurationSec(q.exhaustsInSeconds))}</span>`);
          }
          const extraHtml = extras.length ? `<div style="display:flex;gap:4px">${extras.join('')}</div>` : '';
          return `<div class="quota-group"><div class="quota-head"><strong>${esc(q.label)}</strong>${extraHtml}</div>${rows}</div>`;
        })
        .join('')
    : '<div class="empty">No active Language Server quota data.</div>';

  const agentsHtml = snap.agents.length
    ? snap.agents
        .map((a) => {
          if (a.isMain) return '<span class="badge ok">Main Agent</span>';
          const role = a.role && a.role !== a.name ? ` (${a.role})` : '';
          return `<span class="badge">${esc(a.name)}${esc(role)}</span>`;
        })
        .join(' ')
    : '<span class="muted">No active agents</span>';

  const costSub = snap.planCredits?.planName ? `${snap.planCredits.planName} · List-price est.` : 'List-price est.';

  return `
    <div class="bento">
      <div class="card"><div class="metric-label">Output Speed</div><div class="metric-val">${s?.avgTps !== null && s?.avgTps !== undefined ? `${s.avgTps.toFixed(1)} tok/s` : '—'}</div><div class="metric-sub">${esc(s?.primaryModelLabel || 'No model')}</div></div>
      <div class="card"><div class="metric-label">Avg TTFT</div><div class="metric-val">${s?.avgTtftMs !== null && s?.avgTtftMs !== undefined ? `${fmtInt(s.avgTtftMs)} ms` : '—'}</div><div class="metric-sub">${s ? `${fmtInt(snap.totalStepsCount || s.stepCount)} model turns` : 'No active session'}</div></div>
      <div class="card"><div class="metric-label">Active Context</div><div class="metric-val">${s ? fmtTokens(s.latestContextTokens) : '0'}</div><div class="metric-sub">Cache hit ${s?.latestCacheHitPct !== null && s?.latestCacheHitPct !== undefined ? `${s.latestCacheHitPct.toFixed(1)}%` : '—'}</div></div>
      <div class="card"><div class="metric-label">Quota Remaining</div><div class="metric-val">${headline.text ? esc(headline.text) : '—'}</div><div class="metric-sub">${esc(quotaSub)}</div></div>
      <div class="card"><div class="metric-label">Session Tokens</div><div class="metric-val">${fmtTokens(totTok)}</div><div class="metric-sub">Out ${s ? fmtTokens(s.totalOutputTokens) : '0'} · Think ${s ? fmtTokens(s.totalThinkingTokens) : '0'}</div></div>
      <div class="card"><div class="metric-label">Est. API Cost</div><div class="metric-val">${fmtUsd(s?.totalCostUsd)}</div><div class="metric-sub">${esc(costSub)}</div></div>
    </div>
    <div class="split-2">
      <div class="card"><h3 class="section-title">Model Quota Pools${snap.quotaStale ? ' <span class="badge warn">Stale</span>' : ''}</h3><div class="quota-list">${quotasHtml}</div></div>
      <div class="card">
        <h3 class="section-title">Context Cache &amp; Session Agents</h3>
        <div class="muted">Cached prefix ${ctxCached.toFixed(1)}% · New input ${ctxUncached.toFixed(1)}%</div>
        <div class="ctx-bar"><div class="ctx-cached" style="width:${ctxCached}%"></div><div class="ctx-uncached" style="width:${ctxUncached}%"></div></div>
        <div class="muted" style="margin:8px 0 4px">Session Agents (${snap.agents.length})</div>
        <div style="display:flex;flex-wrap:wrap;gap:5px">${agentsHtml}</div>
      </div>
    </div>
    ${renderContextXRayAndAdvisor(snap)}`;
}

export function renderStepsTableBody(
  snap: DashboardSnapshot,
  st: ViewState
): { rowsHtml: string; shownCount: number; totalCount: number } {
  const q = st.stepSearch.trim().toLowerCase();
  const filtered = snap.steps.filter((r) => {
    if (st.stepFilter === 'anomalies' && r.anomalies.length === 0) return false;
    if (st.stepFilter !== 'all' && st.stepFilter !== 'anomalies' && !r.anomalies.includes(st.stepFilter)) return false;
    if (!q) return true;
    return `${r.agentName} ${r.modelLabel} ${r.toolNames.join(' ')} ${r.anomalies.join(' ')}`.toLowerCase().includes(q);
  });

  const dir = st.sortDesc ? -1 : 1;
  const sorted = [...filtered].sort((a, b) => {
    const val = (r: StepMetricsRow) => (st.sortKey === 'cost' ? (r.cost?.totalUsd ?? -1) : Number(r[st.sortKey] ?? -1));
    return (val(a) - val(b)) * dir;
  });

  const rowsHtml = sorted.length
    ? sorted
        .map((r) => {
          const flags = r.anomalies
            .map((a) => `<span class="badge ${a === 'compaction' ? 'warn' : 'bad'}">${esc(formatAnomalyLabel(a))}</span>`)
            .join(' ');
          return `<tr><td>#${r.stepIndex}</td><td>${esc(r.agentName)}</td><td>${esc(r.modelLabel)}</td><td>${fmtTokens(r.contextTokens)}</td><td>${r.cacheHitPct.toFixed(0)}%</td><td>${fmtTokens(r.outputTokens)} (${fmtTokens(r.thinkingTokens)})</td><td>${r.ttftMs !== null ? `${fmtInt(r.ttftMs)} ms` : '—'}</td><td>${r.tps !== null ? `${r.tps.toFixed(1)} tok/s` : '—'}</td><td>${fmtUsd(r.cost?.totalUsd)}</td><td>${flags || '<span class="muted">—</span>'}</td></tr>`;
        })
        .join('')
    : '<tr><td colspan="10" class="empty">No matching model steps.</td></tr>';

  return { rowsHtml, shownCount: sorted.length, totalCount: snap.totalStepsCount };
}

export function renderSteps(snap: DashboardSnapshot, st: ViewState): string {
  const { rowsHtml, shownCount, totalCount } = renderStepsTableBody(snap, st);
  const chips: Array<{ id: ViewState['stepFilter']; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'anomalies', label: 'Flagged' },
    { id: 'low_cache', label: 'Low Cache' },
    { id: 'cache_ttl_expired', label: 'TTL Expired' },
    { id: 'model_switch_miss', label: 'Model Switch' },
    { id: 'post_compact_rebuild', label: 'Post-Compact' },
    { id: 'slow_ttft', label: 'Slow TTFT' },
    { id: 'context_spike', label: 'Context Spike' },
    { id: 'compaction', label: 'Compacted' },
  ];

  return `<div class="card">
    <div class="chips">
      <input type="search" id="step-search" placeholder="Filter model, agent, or tool…" value="${esc(st.stepSearch)}" />
      ${chips.map((c) => `<button type="button" class="chip ${st.stepFilter === c.id ? 'active' : ''}" data-step-filter="${c.id}">${esc(c.label)}</button>`).join('')}
      <span id="steps-count" class="muted" style="margin-left:auto">${shownCount} of ${totalCount} steps</span>
    </div>
    <div class="table-wrap"><table><thead><tr>
      <th data-sort="stepIndex">#</th><th>Agent</th><th>Model</th><th data-sort="contextTokens">Context</th><th data-sort="cacheHitPct">Cache Hit</th><th>Output (Think)</th><th data-sort="ttftMs">TTFT</th><th data-sort="tps">Speed</th><th data-sort="cost">Est. Cost</th><th>Flags</th>
    </tr></thead><tbody id="steps-tbody">${rowsHtml}</tbody></table></div>
  </div>`;
}

export function renderAnalytics(snap: DashboardSnapshot, st: ViewState): string {
  const a = snap.analytics;
  const ranges: Array<{ id: HistoryRange; label: string }> = [
    { id: '1d', label: '24h' },
    { id: '7d', label: '7d' },
    { id: '14d', label: '14d' },
    { id: '30d', label: '30d' },
    { id: 'all', label: 'All Time' },
  ];
  const rankRows = (rows: typeof a.topModels) =>
    rows.length
      ? rows.slice(0, 6).map((r) => `<tr><td>${esc(r.label)}</td><td>${fmtTokens(r.tokens)}</td><td>${fmtUsd(r.costUsd)}</td><td>${fmtInt(r.count)}</td></tr>`).join('')
      : '<tr><td colspan="4" class="empty">No data in range</td></tr>';

  return `
    <div class="chips">
      ${ranges.map((r) => `<button type="button" class="chip ${st.range === r.id ? 'active' : ''}" data-range="${r.id}">${esc(r.label)}</button>`).join('')}
      <span class="muted" style="margin-left:auto">${fmtInt(a.sessionCount)} sessions · ${fmtTokens(a.totalTokens)} tokens · ${a.overallCacheHitPct.toFixed(1)}% cache hit · ${fmtUsd(a.totalCostUsd)} est.${a.cacheSavingsUsd > 0 ? ` · saved ${fmtUsd(a.cacheSavingsUsd)}` : ''}</span>
    </div>
    <div class="split-2">
      <div class="card"><h3 class="section-title">Daily Token Volume</h3><div class="svg-box">${renderDailyBarChart(a.dailySeries)}</div></div>
      <div class="card"><h3 class="section-title">90-Day Activity Heatmap</h3><div class="svg-box">${renderHeatmap90d(a.heatmapDays, snap.generatedAtMs)}</div></div>
    </div>
    <div class="split-2">
      <div class="card"><h3 class="section-title">Top Models</h3><div class="table-wrap"><table><thead><tr><th>Model</th><th>Tokens</th><th>Est. Cost</th><th>Sessions</th></tr></thead><tbody>${rankRows(a.topModels)}</tbody></table></div></div>
      <div class="card"><h3 class="section-title">Top Workspaces</h3><div class="table-wrap"><table><thead><tr><th>Workspace</th><th>Tokens</th><th>Est. Cost</th><th>Sessions</th></tr></thead><tbody>${rankRows(a.topWorkspaces)}</tbody></table></div></div>
    </div>`;
}

export function renderSafety(snap: DashboardSnapshot): string {
  const sf = snap.safety;
  const events = sf.recentEvents.length
    ? sf.recentEvents
        .map((ev) => {
          const badge = formatSafetyOutcomeBadge(ev);
          return `<tr><td>${esc(fmtTime(ev.timestampMs))}</td><td>${esc(ev.source)}</td><td title="${esc(ev.monitor)}">${esc(formatSafetyMonitorName(ev.monitor))}</td><td><span class="badge ${badge.cls}">${badge.label}</span></td><td>${esc(ev.reason)}</td></tr>`;
        })
        .join('')
    : '<tr><td colspan="5" class="empty">No flagged or deep safety reviews recorded yet.</td></tr>';

  const fileLabel = `${sf.sourcesScanned} log file${sf.sourcesScanned === 1 ? '' : 's'} monitored`;

  return `
    <div class="bento">
      <div class="card"><div class="metric-label">Language Server</div><div class="metric-val">${snap.lsConnected ? 'Connected' : 'Offline'}</div><div class="metric-sub">${snap.lsError ? esc(snap.lsError) : 'Local loopback RPC'}</div></div>
      <div class="card"><div class="metric-label">Session Database</div><div class="metric-val">${snap.sqliteConnected ? 'Read-Only' : 'Unavailable'}</div><div class="metric-sub">${fmtInt(snap.sessions.length)} recent sessions</div></div>
      <div class="card"><div class="metric-label">Tool Safety Gate</div><div class="metric-val">${fmtInt(sf.toolSafetyChecks)}</div><div class="metric-sub">${fmtInt(sf.toolSafetyTriggered)} blocked</div></div>
      <div class="card"><div class="metric-label">Flash-Lite Pre-check</div><div class="metric-val">${fmtInt(sf.flashLiteRuns)}</div><div class="metric-sub">${fmtInt(sf.flashLiteSkipped)} skipped</div></div>
      <div class="card"><div class="metric-label">Deep Risk Review</div><div class="metric-val">${fmtInt(sf.heavyRiskRuns)}</div><div class="metric-sub">${fmtInt(sf.heavyRiskTriggered)} flagged</div></div>
      <div class="card"><div class="metric-label">Rate Limits (429)</div><div class="metric-val">${fmtInt(sf.rateLimit429Count)}</div><div class="metric-sub">${esc(fileLabel)}</div></div>
    </div>
    <div class="card"><h3 class="section-title">Recent Safety Events</h3><div class="table-wrap"><table><thead><tr><th>Time</th><th>Client</th><th>Monitor</th><th>Outcome</th><th>Details</th></tr></thead><tbody>${events}</tbody></table></div></div>`;
}

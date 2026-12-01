import type { AnomalyFlag, DashboardSnapshot, HistoryRange, StepMetricsRow } from '../core/types.ts';
import { renderDailyBarChart, renderHeatmap90d } from './charts.ts';
import { esc, fmtDurationSec, fmtTime, fmtTokens, fmtUsd } from './format.ts';

export interface ViewState {
  range: HistoryRange;
  stepSearch: string;
  stepFilter: 'all' | 'anomalies' | AnomalyFlag;
  sortKey: 'stepIndex' | 'contextTokens' | 'cacheHitPct' | 'ttftMs' | 'tps' | 'cost';
  sortDesc: boolean;
}

export function renderOverview(snap: DashboardSnapshot): string {
  const s = snap.activeSession;
  const tightest = snap.quotaPools[0];
  const totTok = s ? s.totalUncachedInputTokens + s.totalCacheReadTokens + s.totalOutputTokens : 0;
  const ctxCached = s?.latestCacheHitPct ?? 0;
  const ctxUncached = s && s.latestContextTokens > 0 && s.latestCacheHitPct !== null
    ? Math.max(0, 100 - s.latestCacheHitPct)
    : 0;

  const quotasHtml = snap.quotaPools.length
    ? snap.quotaPools
        .map((q) => {
          const cls = q.remainingPct <= 15 ? 'bad' : q.remainingPct <= 35 ? 'warn' : '';
          const paceText = q.paceDeltaPct !== null ? ` · pace ${q.paceDeltaPct >= 0 ? '+' : ''}${q.paceDeltaPct}%` : '';
          const tick = q.expectedRemainingPct !== null
            ? `<div class="pace-tick" style="left:${q.expectedRemainingPct}%" title="Expected linear remaining: ${q.expectedRemainingPct}%"></div>`
            : '';
          return `<div>
            <div class="quota-head">
              <strong>${esc(q.label)}</strong>
              <span class="muted">${q.remainingPct}% left · reset ${esc(fmtDurationSec(q.resetInSeconds))}${esc(paceText)}</span>
            </div>
            <div class="quota-bar-wrap">
              <div class="quota-bar-fill ${cls}" style="width:${q.remainingPct}%"></div>
              ${tick}
            </div>
          </div>`;
        })
        .join('')
    : '<div class="empty">No active Language Server quota data.</div>';

  const agentsHtml = snap.agents.length
    ? snap.agents.map((a) => `<span class="badge ${a.isMain ? 'ok' : ''}">${esc(a.name)} (${esc(a.role)})</span>`).join(' ')
    : '<span class="muted">No active agents</span>';

  return `
    <div class="bento">
      <div class="card"><div class="metric-label">Avg Speed</div><div class="metric-val">${s?.avgTps !== null && s?.avgTps !== undefined ? `${s.avgTps.toFixed(1)} tok/s` : '—'}</div><div class="metric-sub">${esc(s?.primaryModelLabel || 'No model')}</div></div>
      <div class="card"><div class="metric-label">Avg TTFT</div><div class="metric-val">${s?.avgTtftMs !== null && s?.avgTtftMs !== undefined ? `${Math.round(s.avgTtftMs)} ms` : '—'}</div><div class="metric-sub">${s ? `${s.stepCount} recorded steps` : 'No session'}</div></div>
      <div class="card"><div class="metric-label">Latest Context</div><div class="metric-val">${s ? fmtTokens(s.latestContextTokens) : '0'}</div><div class="metric-sub">Cache ${s?.latestCacheHitPct !== null && s?.latestCacheHitPct !== undefined ? `${s.latestCacheHitPct.toFixed(1)}%` : '—'}</div></div>
      <div class="card"><div class="metric-label">Tightest Quota</div><div class="metric-val">${tightest ? `${tightest.remainingPct}%` : '—'}</div><div class="metric-sub">${tightest ? esc(tightest.label) : 'LS offline'}</div></div>
      <div class="card"><div class="metric-label">Session Tokens</div><div class="metric-val">${fmtTokens(totTok)}</div><div class="metric-sub">Out ${s ? fmtTokens(s.totalOutputTokens) : '0'} (Think ${s ? fmtTokens(s.totalThinkingTokens) : '0'})</div></div>
      <div class="card"><div class="metric-label">Est. Cost</div><div class="metric-val">${fmtUsd(s?.totalCostUsd)}</div><div class="metric-sub">${snap.planCredits?.planName ? esc(snap.planCredits.planName) : 'API equiv.'}</div></div>
    </div>
    <div class="split-2">
      <div class="card"><h3 class="section-title">Quota Pools & Linear Pace</h3><div class="quota-list">${quotasHtml}</div></div>
      <div class="card">
        <h3 class="section-title">Latest Context Split & Agents</h3>
        <div class="muted">Cached ${ctxCached.toFixed(1)}% vs Uncached ${ctxUncached.toFixed(1)}%</div>
        <div class="ctx-bar"><div class="ctx-cached" style="width:${ctxCached}%"></div><div class="ctx-uncached" style="width:${ctxUncached}%"></div></div>
        <div class="muted" style="margin:8px 0 4px">Session Agents (${snap.agents.length})</div>
        <div style="display:flex;flex-wrap:wrap;gap:5px">${agentsHtml}</div>
      </div>
    </div>`;
}

export function renderSteps(snap: DashboardSnapshot, st: ViewState): string {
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

  const chips: Array<{ id: ViewState['stepFilter']; label: string }> = [
    { id: 'all', label: 'All' }, { id: 'anomalies', label: 'Anomalies' },
    { id: 'low_cache', label: 'Low Cache' }, { id: 'slow_ttft', label: 'Slow TTFT' },
    { id: 'context_spike', label: 'Spike' }, { id: 'compaction', label: 'Compaction' },
  ];

  const rowsHtml = sorted.length
    ? sorted.map((r) => {
        const flags = r.anomalies.map((a) => `<span class="badge ${a === 'compaction' ? 'warn' : 'bad'}">${esc(a)}</span>`).join(' ');
        return `<tr><td>#${r.stepIndex}</td><td>${esc(r.agentName)}</td><td>${esc(r.modelLabel)}</td><td>${fmtTokens(r.contextTokens)}</td><td>${r.cacheHitPct.toFixed(0)}%</td><td>${fmtTokens(r.outputTokens)} (${fmtTokens(r.thinkingTokens)})</td><td>${r.ttftMs !== null ? `${Math.round(r.ttftMs)}ms` : '—'}</td><td>${r.tps !== null ? r.tps.toFixed(1) : '—'}</td><td>${fmtUsd(r.cost?.totalUsd)}</td><td>${flags || '<span class="muted">—</span>'}</td></tr>`;
      }).join('')
    : '<tr><td colspan="10" class="empty">No matching steps.</td></tr>';

  return `<div class="card">
    <div class="chips">
      <input type="search" id="step-search" placeholder="Filter model, agent, tool..." value="${esc(st.stepSearch)}" />
      ${chips.map((c) => `<button type="button" class="chip ${st.stepFilter === c.id ? 'active' : ''}" data-step-filter="${c.id}">${esc(c.label)}</button>`).join('')}
      <span class="muted" style="margin-left:auto">${sorted.length}/${snap.totalStepsCount} steps</span>
    </div>
    <div class="table-wrap"><table><thead><tr>
      <th data-sort="stepIndex">#</th><th>Agent</th><th>Model</th><th data-sort="contextTokens">Context</th><th data-sort="cacheHitPct">Cache</th><th>Out (Think)</th><th data-sort="ttftMs">TTFT</th><th data-sort="tps">TPS</th><th data-sort="cost">Cost</th><th>Flags</th>
    </tr></thead><tbody>${rowsHtml}</tbody></table></div>
  </div>`;
}

export function renderAnalytics(snap: DashboardSnapshot, st: ViewState): string {
  const a = snap.analytics;
  const ranges: HistoryRange[] = ['1d', '7d', '14d', '30d', 'all'];
  const rankRows = (rows: typeof a.topModels) =>
    rows.length
      ? rows.slice(0, 6).map((r) => `<tr><td>${esc(r.label)}</td><td>${fmtTokens(r.tokens)}</td><td>${fmtUsd(r.costUsd)}</td><td>${r.count}</td></tr>`).join('')
      : '<tr><td colspan="4" class="empty">None</td></tr>';

  return `
    <div class="chips">
      ${ranges.map((r) => `<button type="button" class="chip ${st.range === r ? 'active' : ''}" data-range="${r}">${r.toUpperCase()}</button>`).join('')}
      <span class="muted" style="margin-left:auto">${a.sessionCount} sessions · ${fmtTokens(a.totalTokens)} tok · Cache ${a.overallCacheHitPct.toFixed(1)}% · ${fmtUsd(a.totalCostUsd)}</span>
    </div>
    <div class="split-2">
      <div class="card"><h3 class="section-title">Daily Token Volume</h3><div class="svg-box">${renderDailyBarChart(a.dailySeries)}</div></div>
      <div class="card"><h3 class="section-title">90-Day Activity Heatmap</h3><div class="svg-box">${renderHeatmap90d(a.heatmapDays, snap.generatedAtMs)}</div></div>
    </div>
    <div class="split-2">
      <div class="card"><h3 class="section-title">Top Models</h3><div class="table-wrap"><table><thead><tr><th>Model</th><th>Tokens</th><th>Cost</th><th>Sess</th></tr></thead><tbody>${rankRows(a.topModels)}</tbody></table></div></div>
      <div class="card"><h3 class="section-title">Top Workspaces</h3><div class="table-wrap"><table><thead><tr><th>Workspace</th><th>Tokens</th><th>Cost</th><th>Sess</th></tr></thead><tbody>${rankRows(a.topWorkspaces)}</tbody></table></div></div>
    </div>`;
}

export function renderSafety(snap: DashboardSnapshot): string {
  const sf = snap.safety;
  const events = sf.recentEvents.length
    ? sf.recentEvents.map((ev) => `<tr><td>${esc(fmtTime(ev.timestampMs))}</td><td>${esc(ev.source)}</td><td>${esc(ev.monitor)}</td><td><span class="badge ${ev.triggered ? 'bad' : 'ok'}">${ev.triggered ? 'triggered' : 'clear'}</span></td><td>${esc(ev.reason)}</td></tr>`).join('')
    : '<tr><td colspan="5" class="empty">No triggered or heavy safety events scanned yet.</td></tr>';

  return `
    <div class="bento">
      <div class="card"><div class="metric-label">LS RPC</div><div class="metric-val">${snap.lsConnected ? 'Connected' : 'Offline'}</div><div class="metric-sub">${snap.lsError ? esc(snap.lsError) : 'Loopback Connect'}</div></div>
      <div class="card"><div class="metric-label">SQLite Ledger</div><div class="metric-val">${snap.sqliteConnected ? 'Read-Only' : 'Missing'}</div><div class="metric-sub">PRAGMA query_only</div></div>
      <div class="card"><div class="metric-label">Tool Safety</div><div class="metric-val">${sf.toolSafetyChecks}</div><div class="metric-sub">${sf.toolSafetyTriggered} triggered</div></div>
      <div class="card"><div class="metric-label">Flash-Lite / Heavy</div><div class="metric-val">${sf.flashLiteRuns} / ${sf.heavyRiskRuns}</div><div class="metric-sub">${sf.flashLiteSkipped} skipped · ${sf.heavyRiskTriggered} heavy trig</div></div>
      <div class="card"><div class="metric-label">HTTP 429</div><div class="metric-val">${sf.rateLimit429Count}</div><div class="metric-sub">${sf.sourcesScanned} log source(s)</div></div>
    </div>
    <div class="card"><h3 class="section-title">Recent Safety Events</h3><div class="table-wrap"><table><thead><tr><th>Time</th><th>Source</th><th>Monitor</th><th>Status</th><th>Reason</th></tr></thead><tbody>${events}</tbody></table></div></div>`;
}

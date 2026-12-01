import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps/app-with-deps';
import type { DashboardSnapshot, HistoryRange, MonitorTab } from '../core/types.ts';
import { esc } from './format.ts';
import { renderAnalytics, renderOverview, renderSafety, renderSteps, type ViewState } from './views.ts';

interface UiState extends ViewState {
  snapshot: DashboardSnapshot | null;
  tab: MonitorTab;
  selectedConversationId: string;
  agentFilter: string;
  livePoll: boolean;
  copyStatus: string;
  errorMsg: string | null;
}

const state: UiState = {
  snapshot: null,
  tab: 'overview',
  range: '7d',
  selectedConversationId: '',
  agentFilter: '',
  livePoll: true,
  stepSearch: '',
  stepFilter: 'all',
  sortKey: 'stepIndex',
  sortDesc: true,
  copyStatus: '',
  errorMsg: null,
};

const app = new App({ name: 'AGY Usage Monitor', version: '0.1.0' }, {});
let inFlightPoll: Promise<void> | null = null;

function applyContext(ctx?: McpUiHostContext): void {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

function render(): void {
  const root = document.getElementById('app');
  if (!root) return;
  const snap = state.snapshot;
  if (!snap) {
    root.innerHTML = `<div class="shell"><div class="card empty">${state.errorMsg ? esc(state.errorMsg) : 'Connecting to Antigravity Usage Monitor…'}</div></div>`;
    return;
  }

  const sessionOpts = [
    `<option value="" ${!state.selectedConversationId ? 'selected' : ''}>Auto (Latest Active)</option>`,
    ...snap.sessions.slice(0, 40).map(
      (s) =>
        `<option value="${esc(s.conversationId)}" ${state.selectedConversationId === s.conversationId ? 'selected' : ''}>${esc(s.title.slice(0, 38))}</option>`
    ),
  ].join('');

  const agentOpts = [
    `<option value="" ${!state.agentFilter ? 'selected' : ''}>All Agents (${snap.agents.length})</option>`,
    ...snap.agents.map(
      (a) =>
        `<option value="${esc(a.id)}" ${state.agentFilter === a.id ? 'selected' : ''}>${esc(a.name)}</option>`
    ),
  ].join('');

  const body =
    state.tab === 'overview'
      ? renderOverview(snap)
      : state.tab === 'steps'
        ? renderSteps(snap, state)
        : state.tab === 'analytics'
          ? renderAnalytics(snap, state)
          : renderSafety(snap);

  root.innerHTML = `
    <div class="shell">
      <div class="topbar">
        <div class="brand">
          <span class="dot ${snap.lsConnected ? '' : 'off'}"></span>
          <span>AGY Usage Monitor</span>
        </div>
        <div class="controls">
          <select id="sel-session" title="Select Session">${sessionOpts}</select>
          <select id="sel-agent" title="Filter Agent">${agentOpts}</select>
          <button type="button" id="btn-live" class="${state.livePoll ? 'active' : ''}">${state.livePoll ? 'Live 3s' : 'Paused'}</button>
          <button type="button" id="btn-refresh">Refresh</button>
          <button type="button" id="btn-export">${state.copyStatus || 'Copy .md'}</button>
        </div>
      </div>
      <div class="tabs">
        ${(['overview', 'steps', 'analytics', 'safety'] as MonitorTab[])
          .map(
            (t) =>
              `<button type="button" class="tab-btn ${state.tab === t ? 'active' : ''}" data-tab="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`
          )
          .join('')}
      </div>
      ${body}
    </div>
  `;

  wireEvents();
}

function wireEvents(): void {
  document.getElementById('sel-session')?.addEventListener('change', (e) => {
    state.selectedConversationId = (e.target as HTMLSelectElement).value;
    void pollSnapshot();
  });
  document.getElementById('sel-agent')?.addEventListener('change', (e) => {
    state.agentFilter = (e.target as HTMLSelectElement).value;
    void pollSnapshot();
  });
  document.getElementById('btn-live')?.addEventListener('click', () => {
    state.livePoll = !state.livePoll;
    render();
  });
  document.getElementById('btn-refresh')?.addEventListener('click', () => {
    void pollSnapshot();
  });
  document.getElementById('btn-export')?.addEventListener('click', () => {
    void exportReport();
  });

  for (const btn of document.querySelectorAll<HTMLElement>('[data-tab]')) {
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.tab as MonitorTab;
      render();
    });
  }
  for (const btn of document.querySelectorAll<HTMLElement>('[data-range]')) {
    btn.addEventListener('click', () => {
      state.range = btn.dataset.range as HistoryRange;
      void pollSnapshot();
    });
  }
  for (const btn of document.querySelectorAll<HTMLElement>('[data-step-filter]')) {
    btn.addEventListener('click', () => {
      state.stepFilter = btn.dataset.stepFilter as UiState['stepFilter'];
      render();
    });
  }
  for (const th of document.querySelectorAll<HTMLElement>('[data-sort]')) {
    th.addEventListener('click', () => {
      const k = th.dataset.sort as UiState['sortKey'];
      if (state.sortKey === k) state.sortDesc = !state.sortDesc;
      else {
        state.sortKey = k;
        state.sortDesc = true;
      }
      render();
    });
  }
  const searchEl = document.getElementById('step-search') as HTMLInputElement | null;
  searchEl?.addEventListener('input', () => {
    state.stepSearch = searchEl.value;
    render();
    const next = document.getElementById('step-search') as HTMLInputElement | null;
    if (next) {
      next.focus();
      next.setSelectionRange(state.stepSearch.length, state.stepSearch.length);
    }
  });
}

async function pollSnapshot(): Promise<void> {
  if (inFlightPoll) return inFlightPoll;
  inFlightPoll = (async () => {
    try {
      const caps = app.getHostCapabilities();
      if (!caps?.serverTools) return;
      const res = await app.callServerTool({
        name: 'app_get_snapshot',
        arguments: {
          ...(state.selectedConversationId ? { conversationId: state.selectedConversationId } : {}),
          range: state.range,
          ...(state.agentFilter ? { agentFilter: state.agentFilter } : {}),
        },
      });
      if (res?.structuredContent) {
        state.snapshot = res.structuredContent as unknown as DashboardSnapshot;
        state.errorMsg = null;
        render();
      }
    } catch (err) {
      state.errorMsg = err instanceof Error ? err.message : String(err);
      render();
    } finally {
      inFlightPoll = null;
    }
  })();
  return inFlightPoll;
}

async function exportReport(): Promise<void> {
  try {
    const res = await app.callServerTool({
      name: 'app_export_markdown',
      arguments: {
        ...(state.selectedConversationId ? { conversationId: state.selectedConversationId } : {}),
        range: state.range,
      },
    });
    const md = (res?.structuredContent as { markdown?: string } | undefined)?.markdown || '';
    if (md && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(md);
      state.copyStatus = 'Copied!';
    } else {
      state.copyStatus = 'Ready';
    }
  } catch {
    state.copyStatus = 'Failed';
  }
  render();
  setTimeout(() => {
    state.copyStatus = '';
    render();
  }, 1800);
}

async function boot(): Promise<void> {
  app.ontoolinput = ({ arguments: args }) => {
    if (typeof args?.tab === 'string' && ['overview', 'steps', 'analytics', 'safety'].includes(args.tab)) {
      state.tab = args.tab as MonitorTab;
    }
    if (typeof args?.range === 'string' && ['1d', '7d', '14d', '30d', 'all'].includes(args.range)) {
      state.range = args.range as HistoryRange;
    }
    render();
  };

  app.ontoolresult = (result) => {
    const sc = result?.structuredContent as (DashboardSnapshot & { initialTab?: MonitorTab }) | undefined;
    if (sc) {
      if (sc.initialTab) state.tab = sc.initialTab;
      state.snapshot = sc;
      state.errorMsg = null;
      render();
    }
  };

  app.onhostcontextchanged = (ctx) => applyContext(ctx);

  await app.connect();
  applyContext(app.getHostContext());
  render();

  if (!state.snapshot) {
    await pollSnapshot();
  }

  setInterval(() => {
    if (state.livePoll && document.visibilityState === 'visible') {
      void pollSnapshot();
    }
  }, 3000);
}

void boot();

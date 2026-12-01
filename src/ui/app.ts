import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps/app-with-deps';
import type { DashboardSnapshot, HistoryRange, MonitorTab } from '../core/types.ts';
import { esc } from './format.ts';
import { renderSessionModal } from './session-modal.ts';
import { registerKeyboardShortcuts } from './shortcuts.ts';
import { renderAnalytics, renderOverview, renderSafety, renderSteps, renderStepsTableBody, type ViewState } from './views.ts';

interface UiState extends ViewState {
  snapshot: DashboardSnapshot | null;
  tab: MonitorTab;
  selectedConversationId: string;
  agentFilter: string;
  livePoll: boolean;
  copyStatus: string;
  errorMsg: string | null;
  modalOpen: boolean;
  modalQuery: string;
  modalIndex: number;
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
  modalOpen: false,
  modalQuery: '',
  modalIndex: 0,
};

const app = new App({ name: 'AGY Usage Monitor', version: '0.1.0' }, {});
let inFlightPoll: Promise<void> | null = null;
const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

function applyContext(ctx?: McpUiHostContext): void {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

function getSessionButtonTitle(snap: DashboardSnapshot): string {
  if (!state.selectedConversationId) {
    return snap.activeSession ? `Auto · ${snap.activeSession.title}` : 'Auto (Latest Active)';
  }
  const found = snap.sessions.find((s) => s.conversationId === state.selectedConversationId);
  return found?.title || snap.activeSession?.title || 'Selected Session';
}

function render(): void {
  const root = document.getElementById('app');
  if (!root) return;
  const snap = state.snapshot;
  if (!snap) {
    root.innerHTML = `<div class="shell"><div class="card empty">${state.errorMsg ? esc(state.errorMsg) : 'Connecting to Antigravity Usage Monitor…'}</div></div>`;
    return;
  }

  const agentOpts = [
    `<option value="" ${!state.agentFilter ? 'selected' : ''}>All Agents (${snap.agents.length})</option>`,
    ...snap.agents.map((a) => `<option value="${esc(a.id)}" ${state.agentFilter === a.id ? 'selected' : ''}>${esc(a.name)}</option>`),
  ].join('');

  const body =
    state.tab === 'overview'
      ? renderOverview(snap)
      : state.tab === 'steps'
        ? renderSteps(snap, state)
        : state.tab === 'analytics'
          ? renderAnalytics(snap, state)
          : renderSafety(snap);

  const modalHtml = state.modalOpen
    ? renderSessionModal(snap, {
        query: state.modalQuery,
        cursorIndex: state.modalIndex,
        selectedConversationId: state.selectedConversationId,
      })
    : '';

  root.innerHTML = `
    <div class="shell">
      <div class="topbar">
        <div class="brand">
          <span class="dot ${snap.lsConnected ? '' : 'off'}"></span>
          <span>AGY Usage Monitor</span>
        </div>
        <div class="controls">
          <button type="button" id="btn-session-picker" class="session-btn" title="Switch Session (Ctrl+K / Cmd+K)">
            <span class="session-btn-label">${esc(getSessionButtonTitle(snap))}</span>
            <kbd class="kbd-hint">${isMac ? '⌘K' : 'Ctrl K'}</kbd>
          </button>
          <select id="sel-agent" title="Filter Agent">${agentOpts}</select>
          <button type="button" id="btn-live" class="${state.livePoll ? 'active' : ''}">${state.livePoll ? 'Auto (3s)' : 'Paused'}</button>
          <button type="button" id="btn-refresh">Refresh</button>
          <button type="button" id="btn-export">${state.copyStatus || 'Copy Report'}</button>
        </div>
      </div>
      <div class="tabs">
        ${(['overview', 'steps', 'analytics', 'safety'] as MonitorTab[])
          .map((t) => `<button type="button" class="tab-btn ${state.tab === t ? 'active' : ''}" data-tab="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`)
          .join('')}
      </div>
      ${body}
      ${modalHtml}
    </div>`;

  wireEvents();
  if (state.modalOpen) {
    const inp = document.getElementById('session-modal-input') as HTMLInputElement | null;
    if (inp) {
      inp.focus();
      inp.setSelectionRange(state.modalQuery.length, state.modalQuery.length);
    }
  }
}

function openSessionModal(): void {
  if (!state.snapshot) return;
  state.modalOpen = true;
  state.modalIndex = 0;
  render();
  const inp = document.getElementById('session-modal-input') as HTMLInputElement | null;
  inp?.select();
}

function closeSessionModal(): void {
  if (!state.modalOpen) return;
  state.modalOpen = false;
  render();
}

function selectSessionById(id: string): void {
  state.selectedConversationId = id;
  state.agentFilter = '';
  state.modalOpen = false;
  state.modalQuery = '';
  render();
  void pollSnapshot();
}

function wireEvents(): void {
  document.getElementById('btn-session-picker')?.addEventListener('click', () => openSessionModal());
  document.getElementById('sel-agent')?.addEventListener('change', (e) => {
    state.agentFilter = (e.target as HTMLSelectElement).value;
    void pollSnapshot();
  });
  document.getElementById('btn-live')?.addEventListener('click', () => {
    state.livePoll = !state.livePoll;
    render();
  });
  document.getElementById('btn-refresh')?.addEventListener('click', () => void pollSnapshot());
  document.getElementById('btn-export')?.addEventListener('click', () => void exportReport());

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
      else { state.sortKey = k; state.sortDesc = true; }
      render();
    });
  }
  const searchEl = document.getElementById('step-search') as HTMLInputElement | null;
  searchEl?.addEventListener('input', () => {
    state.stepSearch = searchEl.value;
    if (!state.snapshot) return;
    const { rowsHtml, shownCount, totalCount } = renderStepsTableBody(state.snapshot, state);
    const tbody = document.getElementById('steps-tbody');
    const countEl = document.getElementById('steps-count');
    if (tbody) tbody.innerHTML = rowsHtml;
    if (countEl) countEl.textContent = `${shownCount} of ${totalCount} steps`;
  });

  document.getElementById('session-modal-backdrop')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement)?.id === 'session-modal-backdrop') closeSessionModal();
  });
  document.getElementById('session-modal-input')?.addEventListener('input', (e) => {
    state.modalQuery = (e.target as HTMLInputElement).value;
    state.modalIndex = 0;
    render();
  });
  for (const item of document.querySelectorAll<HTMLElement>('[data-session-id]')) {
    item.addEventListener('click', () => selectSessionById(item.dataset.sessionId || ''));
  }
}

function setupGlobalShortcuts(): void {
  registerKeyboardShortcuts({
    getSnapshot: () => state.snapshot,
    isModalOpen: () => state.modalOpen,
    getModalQuery: () => state.modalQuery,
    getModalIndex: () => state.modalIndex,
    setModalIndex: (idx) => { state.modalIndex = idx; },
    getTab: () => state.tab,
    setTab: (tab) => { state.tab = tab; },
    openModal: openSessionModal,
    closeModal: closeSessionModal,
    selectSession: selectSessionById,
    render,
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
        if (!state.modalOpen) render();
      }
    } catch (err) {
      state.errorMsg = err instanceof Error ? err.message : String(err);
      if (!state.modalOpen) render();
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
      state.copyStatus = 'Copied';
    } else {
      state.copyStatus = 'Ready';
    }
  } catch {
    state.copyStatus = 'Failed';
  }
  render();
  setTimeout(() => { state.copyStatus = ''; render(); }, 1800);
}

async function boot(): Promise<void> {
  setupGlobalShortcuts();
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
  if (!state.snapshot) await pollSnapshot();
  setInterval(() => {
    if (state.livePoll && document.visibilityState === 'visible' && !state.modalOpen) void pollSnapshot();
  }, 3000);
}

void boot();

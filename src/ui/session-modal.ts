import type { DashboardSnapshot, SessionSummaryRecord } from '../core/types.ts';
import { esc, fmtRelativeTime, fmtTokens } from './format.ts';

export function filterSessionsForModal(
  sessions: SessionSummaryRecord[],
  query: string
): SessionSummaryRecord[] {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return sessions;
  return sessions.filter((s) => {
    const hay = `${s.title} ${s.workspace} ${s.primaryModelLabel} ${s.conversationId}`.toLowerCase();
    return hay.includes(q);
  });
}

export interface SessionModalOptions {
  query: string;
  cursorIndex: number;
  selectedConversationId: string;
}

export function renderSessionModal(
  snap: DashboardSnapshot,
  opts: SessionModalOptions
): string {
  const filtered = filterSessionsForModal(snap.sessions, opts.query);
  const autoSelected = opts.cursorIndex === 0 ? 'selected' : '';
  const autoActive = !opts.selectedConversationId ? '<span class="badge ok">Active</span>' : '<span class="badge">Auto</span>';

  const rows: string[] = [
    `<button type="button" class="modal-item ${autoSelected}" data-session-id="" data-modal-idx="0">
      <div class="modal-item-top">
        <span class="dot"></span>
        <span class="modal-item-title">Follow Latest Active Session</span>
        ${autoActive}
      </div>
      <div class="modal-item-meta">Automatically switches to the newest active conversation</div>
    </button>`,
  ];

  for (let i = 0; i < filtered.length; i++) {
    const s = filtered[i];
    const idx = i + 1;
    const isCursor = opts.cursorIndex === idx ? 'selected' : '';
    const isRunning = s.status.includes('RUNNING');
    const isCurrent = opts.selectedConversationId === s.conversationId;
    const totTok = s.totalUncachedInputTokens + s.totalCacheReadTokens + s.totalOutputTokens;
    const metaParts = [
      s.workspace || 'No workspace',
      s.primaryModelLabel !== 'Unknown' ? s.primaryModelLabel : '',
      s.subagentCount > 0 ? `${s.subagentCount} subagent${s.subagentCount === 1 ? '' : 's'}` : '',
      totTok > 0 ? `${fmtTokens(totTok)} tokens` : `${s.stepCount} steps`,
      fmtRelativeTime(s.lastModifiedMs, snap.generatedAtMs),
    ].filter(Boolean);

    rows.push(`<button type="button" class="modal-item ${isCursor}" data-session-id="${esc(s.conversationId)}" data-modal-idx="${idx}">
      <div class="modal-item-top">
        <span class="dot ${isRunning ? '' : 'idle'}"></span>
        <span class="modal-item-title">${esc(s.title)}</span>
        ${isCurrent ? '<span class="badge ok">Pinned</span>' : ''}
      </div>
      <div class="modal-item-meta">${esc(metaParts.join(' · '))}</div>
    </button>`);
  }

  if (filtered.length === 0) {
    rows.push('<div class="empty">No sessions match your search.</div>');
  }

  return `
    <div id="session-modal-backdrop" class="modal-backdrop">
      <div class="modal-dialog" role="dialog" aria-modal="true" aria-label="Switch Session">
        <div class="modal-header">
          <input type="search" id="session-modal-input" class="modal-input" placeholder="Search sessions by title, workspace, or model…" value="${esc(opts.query)}" />
          <kbd class="kbd-hint">Esc</kbd>
        </div>
        <div id="session-modal-list" class="modal-list">${rows.join('')}</div>
        <div class="modal-footer muted">
          <span>↑↓ Navigate · Enter Select · Ctrl+K / ⌘K Toggle</span>
          <span>${filtered.length} session${filtered.length === 1 ? '' : 's'}</span>
        </div>
      </div>
    </div>
  `;
}

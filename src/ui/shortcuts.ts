import type { DashboardSnapshot, MonitorTab } from '../core/types.ts';
import { filterSessionsForModal } from './session-modal.ts';

export interface ShortcutHost {
  getSnapshot: () => DashboardSnapshot | null;
  isModalOpen: () => boolean;
  getModalQuery: () => string;
  getModalIndex: () => number;
  setModalIndex: (idx: number) => void;
  getTab: () => MonitorTab;
  setTab: (tab: MonitorTab) => void;
  openModal: () => void;
  closeModal: () => void;
  selectSession: (id: string) => void;
  render: () => void;
}

export function registerKeyboardShortcuts(host: ShortcutHost): void {
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (host.isModalOpen()) host.closeModal();
      else host.openModal();
      return;
    }

    const snap = host.getSnapshot();
    if (host.isModalOpen() && snap) {
      const filtered = filterSessionsForModal(snap.sessions, host.getModalQuery());
      const totalItems = filtered.length + 1;
      if (e.key === 'Escape') {
        e.preventDefault();
        host.closeModal();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const next = (host.getModalIndex() + 1) % totalItems;
        host.setModalIndex(next);
        host.render();
        document.querySelector(`[data-modal-idx="${next}"]`)?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const next = (host.getModalIndex() - 1 + totalItems) % totalItems;
        host.setModalIndex(next);
        host.render();
        document.querySelector(`[data-modal-idx="${next}"]`)?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const idx = host.getModalIndex();
        const chosen = idx === 0 ? '' : (filtered[idx - 1]?.conversationId || '');
        host.selectSession(chosen);
      }
      return;
    }

    const tag = (e.target as HTMLElement | null)?.tagName || '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    const tabMap: Record<string, MonitorTab> = { '1': 'overview', '2': 'steps', '3': 'analytics', '4': 'safety' };
    if (tabMap[e.key]) {
      host.setTab(tabMap[e.key]);
      host.render();
    } else if (e.key === '/' && host.getTab() === 'steps') {
      e.preventDefault();
      (document.getElementById('step-search') as HTMLInputElement | null)?.focus();
    }
  });
}

import type { AnomalyFlag } from '../core/types.ts';

export function esc(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtInt(n: number | null | undefined): string {
  const val = Number(n || 0);
  if (!Number.isFinite(val)) return '0';
  return Math.round(val).toLocaleString('en-US');
}

export function fmtTokens(n: number | null | undefined): string {
  const val = Number(n || 0);
  if (!Number.isFinite(val) || val <= 0) return '0';
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}k`;
  return String(Math.round(val));
}

export function fmtUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (n === 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

export function fmtDurationSec(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  const s = Math.max(0, Math.round(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function fmtRelativeTime(ms: number, nowMs = Date.now()): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function fmtTime(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatAnomalyLabel(flag: AnomalyFlag): string {
  if (flag === 'low_cache') return 'Low Cache';
  if (flag === 'slow_ttft') return 'Slow TTFT';
  if (flag === 'context_spike') return 'Context Spike';
  if (flag === 'compaction') return 'Compacted';
  return String(flag);
}

export function formatSafetyMonitorName(raw: string): string {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'agy_tool_safety') return 'Tool Safety Gate';
  if (clean === 'sir_flash_lite') return 'Flash-Lite Pre-check';
  if (clean.includes('severe_internal_risks')) return 'Deep Risk Review';
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim() || 'Safety Monitor';
}

export interface PaceBadge {
  label: 'Under pace' | 'On pace' | 'Burning fast';
  cls: 'ok' | '' | 'warn';
  tooltip: string;
}

export function formatPaceBadge(paceDeltaPct: number | null): PaceBadge | null {
  if (paceDeltaPct === null || !Number.isFinite(paceDeltaPct)) return null;
  const sign = paceDeltaPct >= 0 ? '+' : '';
  const tooltip = `Linear window pace delta: ${sign}${paceDeltaPct.toFixed(1)}%`;
  if (paceDeltaPct >= 5) return { label: 'Under pace', cls: 'ok', tooltip };
  if (paceDeltaPct <= -5) return { label: 'Burning fast', cls: 'warn', tooltip };
  return { label: 'On pace', cls: '', tooltip };
}

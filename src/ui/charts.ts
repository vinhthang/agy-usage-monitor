import type { DailySeriesPoint } from '../core/types.ts';
import { esc, fmtTokens, fmtUsd } from './format.ts';

export function renderDailyBarChart(points: DailySeriesPoint[]): string {
  if (!points.length) {
    return '<div class="empty">No historical token data in selected range.</div>';
  }
  const sliced = points.slice(-24);
  const w = 540;
  const h = 130;
  const pad = 18;
  const maxTok = Math.max(1, ...sliced.map((p) => p.tokens));
  const barW = Math.max(6, Math.floor((w - pad * 2) / sliced.length) - 3);

  const bars = sliced
    .map((p, idx) => {
      const barH = Math.max(2, Math.round(((h - pad * 2) * p.tokens) / maxTok));
      const x = pad + idx * (barW + 3);
      const y = h - pad - barH;
      const tip = `${p.dateKey}: ${fmtTokens(p.tokens)} tok (${fmtUsd(p.costUsd)})`;
      return `<rect x="${x}" y="${y}" width="${barW}" height="${barH}" rx="2" fill="var(--accent)" opacity="0.88"><title>${esc(tip)}</title></rect>`;
    })
    .join('');

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="130" role="img" aria-label="Daily token chart">
    <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="var(--border)" stroke-width="1" />
    ${bars}
  </svg>`;
}

export function renderHeatmap90d(points: DailySeriesPoint[], nowMs = Date.now()): string {
  const byDay = new Map<string, DailySeriesPoint>();
  let maxTok = 1;
  for (const p of points) {
    byDay.set(p.dateKey, p);
    if (p.tokens > maxTok) maxTok = p.tokens;
  }

  const cells: string[] = [];
  const totalDays = 91; // 13 weeks
  const start = new Date(nowMs - (totalDays - 1) * 86400 * 1000);
  for (let i = 0; i < totalDays; i++) {
    const d = new Date(start.getTime() + i * 86400 * 1000);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const rec = byDay.get(key);
    const ratio = rec ? rec.tokens / maxTok : 0;
    const col = Math.floor(i / 7);
    const row = i % 7;
    const x = col * 13 + 2;
    const y = row * 13 + 2;
    const opacity = ratio === 0 ? 0.12 : Math.min(1, 0.25 + ratio * 0.75);
    const fill = ratio === 0 ? 'var(--fg-2)' : 'var(--ok)';
    const title = rec ? `${key}: ${fmtTokens(rec.tokens)} tok (${rec.sessions} sessions)` : `${key}: 0`;
    cells.push(
      `<rect x="${x}" y="${y}" width="10" height="10" rx="2" fill="${fill}" opacity="${opacity.toFixed(2)}"><title>${esc(title)}</title></rect>`
    );
  }

  return `<svg viewBox="0 0 174 95" width="100%" height="95" role="img" aria-label="90-day activity heatmap">${cells.join('')}</svg>`;
}

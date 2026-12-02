import type { ContextBucketId, DashboardSnapshot } from '../core/types.ts';
import { esc, fmtDurationSec, fmtTokens } from './format.ts';

const BUCKET_COLORS: Record<ContextBucketId, string> = {
  system_schemas: '#a78bfa',
  tool_outputs: '#38bdf8',
  assistant_thinking: '#34d399',
  subagent_msgs: '#fbbf24',
  user_prompts: '#f472b6',
};

export function renderContextXRayAndAdvisor(snap: DashboardSnapshot): string {
  const ins = snap.contextInsights;
  if (!ins || ins.latestContextTokens <= 0) return '';

  const segs = ins.buckets
    .filter((b) => b.tokens > 0)
    .map(
      (b) =>
        `<div class="ctx-seg" style="width:${b.pct}%;background:${BUCKET_COLORS[b.id]}" title="${esc(b.label)}: ${fmtTokens(b.tokens)} (${b.pct}%)"></div>`
    )
    .join('');

  const scaleDenom = Math.max(ins.windowLimitTokens, ins.latestContextTokens);
  const cliffLeft = Math.min(98, (ins.longContextCliffTokens / scaleDenom) * 100).toFixed(1);
  const compactLeft = Math.min(98, (ins.compactionThresholdTokens / scaleDenom) * 100).toFixed(1);

  const ttl = ins.cacheTtl;
  const ttlBadge = ttl
    ? ttl.state === 'expired'
      ? '<span class="badge bad">Cache Expired</span>'
      : ttl.state === 'cooling'
        ? `<span class="badge warn">Cache Cooling · ${esc(fmtDurationSec(ttl.remainingSeconds))}</span>`
        : `<span class="badge ok">Cache Hot · ${esc(fmtDurationSec(ttl.remainingSeconds))}</span>`
    : '';

  const tierBadge = ins.inLongContextTier
    ? '<span class="badge warn">&gt;200k Tier (2x)</span>'
    : '<span class="badge">Standard Tier</span>';

  const legend = ins.buckets
    .map(
      (b) =>
        `<span class="ctx-legend-item"><i class="ctx-swatch" style="background:${BUCKET_COLORS[b.id]}"></i>${esc(b.label)} <strong>${fmtTokens(b.tokens)}</strong></span>`
    )
    .join('');

  const adviceCls = ins.compaction.recommended ? 'warn' : 'ok';
  const adviceTag = ins.compaction.recommended ? 'Compact Recommended' : 'Keep Session';

  return `<div class="card">
    <div class="quota-head" style="margin-bottom:6px">
      <h3 class="section-title" style="margin:0">Context X-Ray &amp; Cache Advisor</h3>
      <div style="display:flex;gap:4px;flex-wrap:wrap">${ttlBadge}${tierBadge}</div>
    </div>
    <div class="ctx-xray-wrap">
      <div class="ctx-xray-bar">${segs}</div>
      <div class="ctx-tick" style="left:${cliffLeft}%" title="200k long-context pricing cliff"><span>200k</span></div>
      <div class="ctx-tick compact" style="left:${compactLeft}%" title="Auto-Compact threshold (${fmtTokens(ins.compactionThresholdTokens)})"><span>Auto-Compact</span></div>
    </div>
    <div class="ctx-legend">${legend}</div>
    <div class="advisor-box ${adviceCls}">
      <span class="badge ${adviceCls}">${adviceTag}</span>
      <span class="muted">${esc(ins.compaction.reason)}</span>
    </div>
  </div>`;
}

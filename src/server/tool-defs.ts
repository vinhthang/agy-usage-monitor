import type { DashboardSnapshot, QuotaPoolSummary } from '../core/types.ts';

export const APP_RESOURCE_URI = 'ui://agy-usage-monitor/app.html';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';

export function formatDynamicMonitorTitle(quotaPools: QuotaPoolSummary[] = []): string {
  const primary =
    quotaPools.find((q) => q.poolId === 'gemini-4') ||
    quotaPools.find((q) => q.fiveHour || q.weekly) ||
    quotaPools[0];
  if (!primary) return 'Usage Monitor';

  const parts: string[] = [];
  if (primary.fiveHour && !primary.fiveHour.disabled) {
    parts.push(`5h ${Math.round(primary.fiveHour.remainingPct)}%`);
  }
  if (primary.weekly && !primary.weekly.disabled) {
    parts.push(`Wk ${Math.round(primary.weekly.remainingPct)}%`);
  }
  if (parts.length === 0 && primary.buckets.length === 0) {
    parts.push(`${Math.round(primary.remainingPct)}%`);
  }
  return parts.length > 0 ? `Usage Monitor · ${parts.join(' · ')}` : 'Usage Monitor';
}

export function getToolDefinitions(dynamicTitle = 'Usage Monitor') {
  return [
    {
      name: 'open_usage_monitor',
      title: dynamicTitle,
      description:
        'Open the read-only Antigravity Usage & Speed Monitor UI (live TPS, TTFT, context breakdown, 5h + weekly quota pacing, subagent steps, analytics, and safety monitor).',
      inputSchema: {
        type: 'object',
        properties: {
          conversationId: { type: 'string', description: 'Optional conversation UUID to inspect.' },
          range: {
            type: 'string',
            enum: ['1d', '7d', '14d', '30d', 'all'],
            description: 'Optional analytics time range.',
          },
          tab: {
            type: 'string',
            enum: ['overview', 'steps', 'analytics', 'safety'],
            description: 'Optional initial UI tab.',
          },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: {
          resourceUri: APP_RESOURCE_URI,
          visibility: ['model', 'app'],
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: dynamicTitle },
            { type: 'global', title: dynamicTitle },
          ],
        },
      },
    },
    {
      name: 'app_get_snapshot',
      title: 'Get Usage Snapshot',
      description: 'App-only polling endpoint returning the latest read-only telemetry snapshot.',
      inputSchema: {
        type: 'object',
        properties: {
          conversationId: { type: 'string' },
          range: { type: 'string', enum: ['1d', '7d', '14d', '30d', 'all'] },
          agentFilter: { type: 'string' },
        },
        additionalProperties: false,
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_export_markdown',
      title: 'Export Usage Markdown',
      description: 'App-only endpoint returning a sanitized Markdown summary of the selected session.',
      inputSchema: {
        type: 'object',
        properties: {
          conversationId: { type: 'string' },
          range: { type: 'string', enum: ['1d', '7d', '14d', '30d', 'all'] },
          agentFilter: { type: 'string' },
        },
        additionalProperties: false,
      },
      _meta: { ui: { visibility: ['app'] } },
    },
  ];
}

export function formatToolSummaryText(snapshot: DashboardSnapshot): string {
  const s = snapshot.activeSession;
  const quotaStr =
    snapshot.quotaPools.length > 0
      ? snapshot.quotaPools
          .map((q) => {
            const winParts: string[] = [];
            if (q.fiveHour) winParts.push(q.fiveHour.disabled ? '5h paused' : `5h ${q.fiveHour.remainingPct}%`);
            if (q.weekly) winParts.push(`Wk ${q.weekly.remainingPct}%`);
            return `${q.label}: ${winParts.length ? winParts.join(' / ') : `${q.remainingPct}%`}`;
          })
          .join(', ')
      : 'Unavailable';
  if (!s) {
    return `AGY Usage Monitor ready. LS=${snapshot.lsConnected ? 'connected' : 'offline'}, Quotas=[${quotaStr}]`;
  }
  const tps = s.avgTps !== null ? `${s.avgTps.toFixed(1)} tok/s` : 'N/A';
  const ttft = s.avgTtftMs !== null ? `${Math.round(s.avgTtftMs)}ms` : 'N/A';
  const cache = s.latestCacheHitPct !== null ? `${s.latestCacheHitPct.toFixed(1)}%` : 'N/A';
  const cost = s.totalCostUsd !== null ? `$${s.totalCostUsd.toFixed(4)}` : 'N/A';
  return `Session "${s.title}" (${s.primaryModelLabel}): Speed=${tps}, TTFT=${ttft}, Context=${s.latestContextTokens} (Cache ${cache}), Cost=${cost}. Quotas=[${quotaStr}]`;
}

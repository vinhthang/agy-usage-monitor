import { UUID_RE } from '../core/transcript-reader.ts';
import type { DashboardSnapshot, QuotaPoolSummary } from '../core/types.ts';
import { fmtDurationSec, formatQuotaHeadline } from '../ui/format.ts';

export const APP_RESOURCE_URI = 'ui://agy-usage-monitor/app.html';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';
const CONVERSATION_ID_SCHEMA = {
  type: 'string',
  pattern: UUID_RE.source,
  description: 'Optional conversation UUID to inspect.',
};

export function formatDynamicMonitorTitle(quotaPools: QuotaPoolSummary[] = []): string {
  const headline = formatQuotaHeadline(quotaPools);
  return headline.text ? `Usage Monitor · ${headline.text}` : 'Usage Monitor';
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
          conversationId: CONVERSATION_ID_SCHEMA,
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
          conversationId: CONVERSATION_ID_SCHEMA,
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
          conversationId: CONVERSATION_ID_SCHEMA,
          range: { type: 'string', enum: ['1d', '7d', '14d', '30d', 'all'] },
          agentFilter: { type: 'string' },
        },
        additionalProperties: false,
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_export_handoff',
      title: 'Export Session Handoff',
      description: 'App-only endpoint generating a zero-LLM session handoff brief for fresh chats.',
      inputSchema: {
        type: 'object',
        properties: {
          conversationId: CONVERSATION_ID_SCHEMA,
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
            if (q.fiveHour) {
              if (q.fiveHour.disabled) {
                winParts.push('5h paused');
              } else {
                const winLabel = q.fiveHour.resetInSeconds !== null ? fmtDurationSec(q.fiveHour.resetInSeconds) : '5h';
                winParts.push(`${winLabel} ${q.fiveHour.remainingPct}%`);
              }
            }
            if (q.weekly) {
              const wkLabel = q.weekly.resetInSeconds !== null ? fmtDurationSec(q.weekly.resetInSeconds) : 'Wk';
              winParts.push(`${wkLabel} ${q.weekly.remainingPct}%`);
            }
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

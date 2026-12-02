import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isValidConversationId } from '../core/transcript-reader.ts';
import type { DashboardSnapshot, HistoryRange, QuotaPoolSummary } from '../core/types.ts';
import {
  APP_MIME_TYPE,
  APP_RESOURCE_URI,
  formatDynamicMonitorTitle,
  formatToolSummaryText,
  getToolDefinitions,
} from './tool-defs.ts';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface McpServerDeps {
  appHtmlPath?: string;
  getQuotaPools?: () => Promise<QuotaPoolSummary[]>;
  getSnapshot: (query: {
    conversationId?: string;
    range?: HistoryRange;
    agentFilter?: string;
  }) => Promise<DashboardSnapshot>;
  exportMarkdown: (query: {
    conversationId?: string;
    range?: HistoryRange;
    agentFilter?: string;
  }) => Promise<string>;
  exportHandoff?: (query: {
    conversationId?: string;
    range?: HistoryRange;
    agentFilter?: string;
  }) => Promise<string>;
}

function defaultAppHtmlPath(): string {
  const envPath = String(process.env.AGY_USAGE_MONITOR_APP_HTML || '').trim();
  if (envPath) return envPath;
  const here = dirname(fileURLToPath(import.meta.url));
  const distSibling = join(here, 'app.html');
  if (existsSync(distSibling)) return distSibling;
  return join(here, '..', '..', 'dist', 'app.html');
}

export class McpStdioServer {
  private readonly deps: McpServerDeps;
  private lastEmittedTitle: string | null = null;
  private activeOutput: NodeJS.WritableStream | null = null;

  constructor(deps: McpServerDeps) {
    this.deps = deps;
  }

  private readAppHtml(): string {
    const htmlPath = this.deps.appHtmlPath || defaultAppHtmlPath();
    if (!existsSync(htmlPath)) {
      return '<!doctype html><html><body><p>AGY Usage Monitor bundle not built. Run npm run build.</p></body></html>';
    }
    return readFileSync(htmlPath, 'utf8');
  }

  private maybeNotifyTitleChanged(pools: QuotaPoolSummary[]): void {
    const nextTitle = formatDynamicMonitorTitle(pools);
    if (this.lastEmittedTitle === null) {
      this.lastEmittedTitle = nextTitle;
      return;
    }
    if (nextTitle !== this.lastEmittedTitle) {
      this.lastEmittedTitle = nextTitle;
      if (this.activeOutput) {
        this.activeOutput.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })}\n`);
      }
    }
  }

  async handleRequest(req: JsonRpcRequest): Promise<Record<string, unknown> | null> {
    const method = String(req.method || '');
    const id = req.id;
    const isNotification = id === undefined || id === null;

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return null;
    }

    const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result });
    const err = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

    if (isNotification) return null;

    try {
      if (method === 'initialize') {
        const clientProto =
          typeof req.params?.protocolVersion === 'string' && req.params.protocolVersion
            ? req.params.protocolVersion
            : '2025-03-26';
        return ok({
          protocolVersion: clientProto,
          capabilities: {
            tools: { listChanged: true },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: { name: 'agy-usage-monitor', version: '0.1.1' },
        });
      }

      if (method === 'ping') return ok({});

      if (method === 'tools/list') {
        let dynamicTitle = this.lastEmittedTitle || 'Usage Monitor';
        if (this.deps.getQuotaPools) {
          try {
            const pools = await this.deps.getQuotaPools();
            dynamicTitle = formatDynamicMonitorTitle(pools);
          } catch {
            // Keep cached or default title if LS is temporarily unreachable
          }
        }
        this.lastEmittedTitle = dynamicTitle;
        return ok({ tools: getToolDefinitions(dynamicTitle) });
      }

      if (method === 'resources/list') {
        return ok({
          resources: [
            {
              uri: APP_RESOURCE_URI,
              name: 'AGY Usage Monitor UI',
              description: 'Interactive read-only telemetry dashboard for Antigravity.',
              mimeType: APP_MIME_TYPE,
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        });
      }

      if (method === 'resources/read') {
        const uri = String(req.params?.uri || '');
        if (uri !== APP_RESOURCE_URI) return err(-32002, `Unknown resource URI: ${uri}`);
        return ok({
          contents: [
            {
              uri: APP_RESOURCE_URI,
              mimeType: APP_MIME_TYPE,
              text: this.readAppHtml(),
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        });
      }

      if (method === 'tools/call') {
        const name = String(req.params?.name || '');
        const args = (req.params?.arguments || {}) as {
          conversationId?: string;
          range?: HistoryRange;
          agentFilter?: string;
          tab?: string;
        };

        if (args.conversationId !== undefined && args.conversationId !== '' && !isValidConversationId(args.conversationId)) {
          return err(-32602, 'Invalid conversationId: expected UUID format');
        }

        if (name === 'open_usage_monitor') {
          const snapshot = await this.deps.getSnapshot({
            conversationId: args.conversationId,
            range: args.range,
          });
          this.maybeNotifyTitleChanged(snapshot.quotaPools);
          return ok({
            content: [{ type: 'text', text: formatToolSummaryText(snapshot) }],
            structuredContent: { ...snapshot, initialTab: args.tab || 'overview' },
          });
        }

        if (name === 'app_get_snapshot') {
          const snapshot = await this.deps.getSnapshot({
            conversationId: args.conversationId,
            range: args.range,
            agentFilter: args.agentFilter,
          });
          this.maybeNotifyTitleChanged(snapshot.quotaPools);
          return ok({ content: [{ type: 'text', text: 'ok' }], structuredContent: snapshot });
        }

        if (name === 'app_export_markdown') {
          const markdown = await this.deps.exportMarkdown({
            conversationId: args.conversationId,
            range: args.range,
            agentFilter: args.agentFilter,
          });
          return ok({ content: [{ type: 'text', text: markdown }], structuredContent: { markdown } });
        }

        if (name === 'app_export_handoff') {
          const fn = this.deps.exportHandoff ?? this.deps.exportMarkdown;
          const markdown = await fn({
            conversationId: args.conversationId,
            range: args.range,
            agentFilter: args.agentFilter,
          });
          return ok({ content: [{ type: 'text', text: markdown }], structuredContent: { markdown } });
        }

        return err(-32601, `Unknown tool: ${name}`);
      }

      return err(-32601, `Method not found: ${method}`);
    } catch (e) {
      return err(-32603, e instanceof Error ? e.message : String(e));
    }
  }

  attach(input: NodeJS.ReadableStream, output: NodeJS.WritableStream): void {
    this.activeOutput = output;
    let buffer = '';

    const processLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      void (async () => {
        try {
          const msg = JSON.parse(trimmed) as JsonRpcRequest;
          const reply = await this.handleRequest(msg);
          if (reply) output.write(`${JSON.stringify(reply)}\n`);
        } catch (parseErr) {
          process.stderr.write(
            `[agy-usage-monitor] invalid JSON-RPC message: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}\n`
          );
        }
      })();
    };

    input.setEncoding?.('utf8');
    input.on('data', (chunk: string | Buffer) => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) processLine(line);
    });

    input.on('end', () => {
      if (buffer.trim()) {
        processLine(buffer);
        buffer = '';
      }
    });
  }
}

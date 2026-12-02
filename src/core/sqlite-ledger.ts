import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { readTranscriptSteps, resolveSafeTranscriptPath } from './transcript-reader.ts';
import { summarizeSessionSteps } from './step-metrics.ts';
import type { DailyUsageSlice, ModelIdentity, ModelUsageSlice, SessionSummaryRecord } from './types.ts';

interface RawSummaryRow {
  conversation_id: string;
  title: string;
  step_count: number;
  last_modified_time: string;
  workspace_uris: string;
  status: string;
  agent_name: string;
  parent_conversation_id: string;
  nesting_depth: number;
  last_user_input_time: string;
  mapped_parent_id: string | null;
}

export interface CachedSessionMetrics {
  stepCount: number;
  lastModifiedMs: number;
  totalUncachedInputTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  totalThinkingTokens: number;
  totalCostUsd: number | null;
  totalCacheSavedUsd: number | null;
  avgTps: number | null;
  avgTtftMs: number | null;
  latestContextTokens: number;
  latestCacheHitPct: number | null;
  primaryModelId: string;
  primaryModelLabel: string;
  byModel?: Record<string, ModelUsageSlice>;
  byDate?: Record<string, DailyUsageSlice>;
  firstEditContextTokens?: number | null;
}

interface LedgerCacheFile {
  version: 4;
  sessions: Record<string, CachedSessionMetrics>;
}

interface SnapshotMemo {
  stamp: string;
  roots: SessionSummaryRecord[];
  allById: Map<string, SessionSummaryRecord>;
  childrenByParent: Map<string, SessionSummaryRecord[]>;
}

function parseWorkspaceName(uris: string): string {
  const first = String(uris || '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .find(Boolean);
  if (!first) return '';
  try {
    const clean = first.startsWith('file://') ? decodeURIComponent(new URL(first).pathname) : first;
    const parts = clean.replace(/\/+$/, '').split('/').filter(Boolean);
    return parts[parts.length - 1] || clean;
  } catch {
    return first;
  }
}

function parseSqliteTimeMs(raw: unknown): number {
  if (typeof raw !== 'string' || !raw.trim()) return 0;
  const iso = raw.trim().replace(' ', 'T');
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export class SqliteTrajectoryLedger {
  private readonly dbPath: string;
  private readonly brainDir: string;
  private readonly cachePath: string;
  private cache: LedgerCacheFile;
  private lastMemo: SnapshotMemo | null = null;

  constructor(options: { dbPath?: string; brainDir?: string; dataDir?: string } = {}) {
    const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
    const agyDir = join(geminiDir, 'antigravity');
    this.dbPath = options.dbPath || join(agyDir, 'conversation_summaries.db');
    this.brainDir = options.brainDir || join(agyDir, 'brain');
    const dataDir =
      options.dataDir || process.env.AGY_USAGE_MONITOR_DATA_DIR || join(agyDir, 'plugin_data', 'agy-usage-monitor');
    this.cachePath = join(dataDir, 'ledger-cache.json');
    this.cache = this.loadCache();
  }

  private loadCache(): LedgerCacheFile {
    try {
      if (existsSync(this.cachePath)) {
        const parsed = JSON.parse(readFileSync(this.cachePath, 'utf8')) as LedgerCacheFile;
        if (parsed?.version === 4 && parsed.sessions && typeof parsed.sessions === 'object') {
          return parsed;
        }
      }
    } catch {
      // Fall back to clean cache
    }
    return { version: 4, sessions: {} };
  }

  private getDbStamp(mapSize: number): string | null {
    if (!existsSync(this.dbPath)) return null;
    try {
      const dbMtime = statSync(this.dbPath).mtimeMs;
      const walPath = `${this.dbPath}-wal`;
      const walMtime = existsSync(walPath) ? statSync(walPath).mtimeMs : 0;
      return `${dbMtime}:${walMtime}:${mapSize}`;
    } catch {
      return null;
    }
  }

  saveCache(): void {
    try {
      mkdirSync(dirname(this.cachePath), { recursive: true });
      const tmp = `${this.cachePath}.tmp-${process.pid}`;
      writeFileSync(tmp, JSON.stringify(this.cache), 'utf8');
      renameSync(tmp, this.cachePath);
    } catch {
      // Cache persistence is best-effort
    }
  }

  getCachedMetrics(conversationId: string): CachedSessionMetrics | undefined {
    return this.cache.sessions[conversationId];
  }

  updateCachedMetrics(conversationId: string, metrics: CachedSessionMetrics): void {
    this.cache.sessions[conversationId] = metrics;
  }

  listSessions(dynamicModelMap?: ReadonlyMap<string, ModelIdentity>): {
    sqliteConnected: boolean;
    roots: SessionSummaryRecord[];
    allById: Map<string, SessionSummaryRecord>;
    childrenByParent: Map<string, SessionSummaryRecord[]>;
  } {
    const allById = new Map<string, SessionSummaryRecord>();
    const childrenByParent = new Map<string, SessionSummaryRecord[]>();

    if (!existsSync(this.dbPath)) {
      this.lastMemo = null;
      return { sqliteConnected: false, roots: [], allById, childrenByParent };
    }

    const stamp = this.getDbStamp(dynamicModelMap?.size ?? 0);
    if (stamp && this.lastMemo && this.lastMemo.stamp === stamp) {
      return {
        sqliteConnected: true,
        roots: this.lastMemo.roots,
        allById: this.lastMemo.allById,
        childrenByParent: this.lastMemo.childrenByParent,
      };
    }

    const runQuery = (target: string): RawSummaryRow[] => {
      const db = new DatabaseSync(target, { open: true, readOnly: true });
      try {
        db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 250;');
        return db
          .prepare(
            `SELECT cs.conversation_id, cs.title, cs.step_count, cs.last_modified_time,
              cs.workspace_uris, cs.status, cs.agent_name, cs.parent_conversation_id,
              cs.nesting_depth, cs.last_user_input_time, cp.parent_id AS mapped_parent_id
            FROM conversation_summaries cs
            LEFT JOIN conversation_parents cp ON cp.conversation_id = cs.conversation_id
            ORDER BY cs.last_modified_time DESC LIMIT 500`
          )
          .all() as unknown as RawSummaryRow[];
      } finally {
        try {
          db.close();
        } catch {
          // ignore close errors on read-only handle
        }
      }
    };

    let rows: RawSummaryRow[] = [];
    try {
      try {
        rows = runQuery(this.dbPath);
      } catch {
        // Fallback when WAL-mode DB lacks -shm/-wal in a read-only directory
        rows = runQuery(`${pathToFileURL(this.dbPath).href}?mode=ro&immutable=1`);
      }
    } catch {
      return { sqliteConnected: false, roots: [], allById, childrenByParent };
    }

    let cacheDirty = false;
    for (const r of rows) {
      const id = String(r.conversation_id || '').trim();
      if (!id) continue;

      const lastModifiedMs = parseSqliteTimeMs(r.last_modified_time);
      const lastUserInputMs = parseSqliteTimeMs(r.last_user_input_time);
      const stepCount = Number(r.step_count || 0) || 0;
      const parentId = String(r.mapped_parent_id || r.parent_conversation_id || '').trim();

      let cached = this.cache.sessions[id];
      if (!cached || cached.stepCount !== stepCount || cached.lastModifiedMs !== lastModifiedMs) {
        const txPath = resolveSafeTranscriptPath(this.brainDir, id);
        if (txPath && existsSync(txPath)) {
          const steps = readTranscriptSteps(
            txPath,
            {
              id,
              name: r.agent_name || (parentId ? 'Subagent' : 'Main Agent'),
              role: r.agent_name || 'agent',
              isMain: !parentId,
            },
            dynamicModelMap
          );
          if (steps.length > 0) {
            const sum = summarizeSessionSteps(steps);
            cached = {
              stepCount,
              lastModifiedMs,
              ...sum,
            };
            this.cache.sessions[id] = cached;
            cacheDirty = true;
          }
        }
      }

      const rec: SessionSummaryRecord = {
        conversationId: id,
        title: String(r.title || '').trim() || id.slice(0, 8),
        status: String(r.status || ''),
        workspace: parseWorkspaceName(r.workspace_uris),
        stepCount,
        lastModifiedMs,
        lastUserInputMs,
        subagentCount: 0,
        childIds: [],
        agentName: String(r.agent_name || '').trim(),
        parentConversationId: parentId,
        nestingDepth: Number(r.nesting_depth || 0) || 0,
        totalUncachedInputTokens: cached?.totalUncachedInputTokens ?? 0,
        totalCacheReadTokens: cached?.totalCacheReadTokens ?? 0,
        totalOutputTokens: cached?.totalOutputTokens ?? 0,
        totalThinkingTokens: cached?.totalThinkingTokens ?? 0,
        totalCostUsd: cached?.totalCostUsd ?? null,
        totalCacheSavedUsd: cached?.totalCacheSavedUsd ?? null,
        avgTps: cached?.avgTps ?? null,
        avgTtftMs: cached?.avgTtftMs ?? null,
        latestContextTokens: cached?.latestContextTokens ?? 0,
        latestCacheHitPct: cached?.latestCacheHitPct ?? null,
        primaryModelId: cached?.primaryModelId ?? 'unknown',
        primaryModelLabel: cached?.primaryModelLabel ?? 'Unknown',
        ...(cached?.byModel ? { byModel: cached.byModel } : {}),
        ...(cached?.byDate ? { byDate: cached.byDate } : {}),
        ...(cached?.firstEditContextTokens !== undefined ? { firstEditContextTokens: cached.firstEditContextTokens } : {}),
      };

      allById.set(id, rec);
      if (parentId) {
        const list = childrenByParent.get(parentId) || [];
        list.push(rec);
        childrenByParent.set(parentId, list);
      }
    }

    if (cacheDirty) this.saveCache();

    const roots: SessionSummaryRecord[] = [];
    for (const rec of allById.values()) {
      const children = childrenByParent.get(rec.conversationId) || [];
      rec.childIds = children.map((c) => c.conversationId);
      rec.subagentCount = children.length;
      if (!rec.parentConversationId || !allById.has(rec.parentConversationId)) {
        roots.push(rec);
      }
    }

    roots.sort((a, b) => b.lastModifiedMs - a.lastModifiedMs);
    if (stamp) {
      this.lastMemo = { stamp, roots, allById, childrenByParent };
    }
    return { sqliteConnected: true, roots, allById, childrenByParent };
  }
}

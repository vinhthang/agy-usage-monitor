import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { estimateStepCostUsd, resolveModelIdentity } from './pricing.ts';
import { classifyColdCacheFlag } from './step-metrics.ts';
import type { AgentDescriptor, AnomalyFlag, ModelIdentity, StepMetricsRow } from './types.ts';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;

export function isValidConversationId(raw: unknown): boolean {
  return typeof raw === 'string' && UUID_RE.test(raw.trim());
}

export function resolveSafeTranscriptPath(brainDir: string, conversationId: string): string | null {
  if (!isValidConversationId(conversationId)) return null;
  const root = resolve(brainDir);
  const full = resolve(root, conversationId.trim(), '.system_generated', 'logs', 'transcript.jsonl');
  if (!full.startsWith(`${root}${sep}`)) return null;
  return full;
}

interface TranscriptLine {
  step_index?: number;
  type?: string;
  status?: string;
  created_at?: string;
  model?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  thinking?: string;
  content?: string;
  tool_calls?: Array<{ name?: string; tool_name?: string; args?: Record<string, unknown> }>;
}

function readBoundedTailUtf8(filePath: string, maxBytes: number): string {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const size = fstatSync(fd).size;
    if (size <= 0) return '';
    const cap = Math.max(1, maxBytes);
    const start = size > cap ? size - cap : 0;
    const toRead = size - start;
    const buf = Buffer.allocUnsafe(toRead);
    const readBytes = readSync(fd, buf, 0, toRead, start);
    let text = buf.subarray(0, readBytes).toString('utf8');
    if (start > 0) {
      const nl = text.indexOf('\n');
      if (nl === -1) return '';
      text = text.slice(nl + 1);
    }
    return text;
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore close errors on read-only handle
      }
    }
  }
}

export interface TranscriptHintSummary {
  recentUserRequests: string[];
  touchedFiles: string[];
  charBuckets: {
    systemAndSchemas: number;
    toolOutputs: number;
    assistantAndThinking: number;
    subagentMsgs: number;
    userPrompts: number;
  };
}

function extractCleanUserRequest(raw: string): string {
  const m = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  const stripped = raw.replace(
    /<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*?<\/(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>/gi,
    ''
  );
  const body = (m ? m[1] : stripped).trim();
  return body.replace(/\s+/g, ' ').slice(0, 220);
}

function unquoteArg(val: unknown): string {
  const s = String(val ?? '').trim();
  return s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
}

export function readTranscriptHints(
  transcriptPath: string,
  options: { maxBytes?: number } = {}
): TranscriptHintSummary {
  const empty: TranscriptHintSummary = {
    recentUserRequests: [],
    touchedFiles: [],
    charBuckets: { systemAndSchemas: 0, toolOutputs: 0, assistantAndThinking: 0, subagentMsgs: 0, userPrompts: 0 },
  };
  if (!transcriptPath || !existsSync(transcriptPath)) return empty;
  const text = readBoundedTailUtf8(transcriptPath, options.maxBytes ?? 2 * 1024 * 1024);
  if (!text) return empty;

  const userReqs: string[] = [];
  const fileSet = new Set<string>();
  const buckets = empty.charBuckets;

  for (const rawLine of text.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let entry: TranscriptLine;
    try {
      entry = JSON.parse(trimmed) as TranscriptLine;
    } catch {
      continue;
    }
    const kind = String(entry.type || '');
    const content = typeof entry.content === 'string' ? entry.content : '';
    const thinking = typeof entry.thinking === 'string' ? entry.thinking : '';

    if (kind === 'USER_INPUT' || content.includes('<USER_REQUEST>')) {
      const clean = extractCleanUserRequest(content);
      if (clean) userReqs.push(clean);
      buckets.userPrompts += content.length;
    } else if (kind === 'PLANNER_RESPONSE') {
      buckets.assistantAndThinking += content.length + thinking.length;
    } else if (content.includes('subagent') || content.includes('conversation://')) {
      buckets.subagentMsgs += content.length;
    } else {
      buckets.toolOutputs += content.length;
    }

    if (Array.isArray(entry.tool_calls)) {
      for (const tc of entry.tool_calls) {
        const args = tc?.args || {};
        const p = unquoteArg(args.Path ?? args.path ?? args.TargetFile ?? args.file_path ?? '');
        if (p && !p.includes('node_modules')) fileSet.add(p);
      }
    }
  }

  return {
    recentUserRequests: userReqs.slice(-5),
    touchedFiles: Array.from(fileSet).slice(-12),
    charBuckets: buckets,
  };
}

export function readTranscriptSteps(
  transcriptPath: string,
  agent: AgentDescriptor,
  dynamicModelMap?: ReadonlyMap<string, ModelIdentity>,
  options: { maxBytes?: number } = {}
): StepMetricsRow[] {
  if (!transcriptPath || !existsSync(transcriptPath)) return [];
  const text = readBoundedTailUtf8(transcriptPath, options.maxBytes ?? MAX_TRANSCRIPT_BYTES);
  if (!text) return [];

  const rows: StepMetricsRow[] = [];
  let prevContextTokens = 0;
  let prevCreatedAtMs = 0;
  let prevModelId = '';
  let prevCompacted = false;
  const lines = text.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]?.trim();
    if (!raw) continue;

    let entry: TranscriptLine;
    try {
      entry = JSON.parse(raw) as TranscriptLine;
    } catch {
      // Ignore partial trailing line while Antigravity is actively appending
      continue;
    }

    const uncachedInputTokens = Math.max(0, Number(entry.input_tokens || 0) || 0);
    const cacheReadTokens = Math.max(0, Number(entry.cache_read_tokens || 0) || 0);
    const contextTokens = uncachedInputTokens + cacheReadTokens;
    const outputTokens = Math.max(0, Number(entry.output_tokens || 0) || 0);
    if (contextTokens === 0 && outputTokens === 0) continue;

    const stepIndex = Number.isInteger(entry.step_index) ? Number(entry.step_index) : i;
    const identity = resolveModelIdentity(entry.model || '', dynamicModelMap);
    const cacheHitPct = contextTokens > 0 ? (cacheReadTokens / contextTokens) * 100 : 0;
    const createdAtMs = entry.created_at ? Date.parse(entry.created_at) || 0 : 0;
    const toolNames = Array.isArray(entry.tool_calls)
      ? entry.tool_calls.map((t) => String(t?.name || t?.tool_name || '').trim()).filter(Boolean)
      : [];

    const isCompacted = prevContextTokens >= 80_000 && contextTokens <= prevContextTokens * 0.55;
    const anomalies: AnomalyFlag[] = [];
    if (contextTokens >= 20_000 && cacheHitPct < 20) {
      anomalies.push('low_cache');
      const coldCause = classifyColdCacheFlag({
        prevFinishedAtMs: prevCreatedAtMs,
        currCreatedAtMs: createdAtMs,
        prevModelId,
        currModelId: identity.modelId,
        prevCompacted,
      });
      if (coldCause) anomalies.push(coldCause);
    }
    if (contextTokens >= 150_000) anomalies.push('context_spike');
    if (isCompacted) anomalies.push('compaction');
    prevContextTokens = contextTokens;
    prevCreatedAtMs = createdAtMs;
    prevModelId = identity.modelId;
    prevCompacted = isCompacted;

    rows.push({
      stepKey: `${agent.id}:${stepIndex}`,
      stepIndex,
      agentId: agent.id,
      agentName: agent.name,
      isMainAgent: agent.isMain,
      type: String(entry.type || 'PLANNER_RESPONSE'),
      status: String(entry.status || 'DONE'),
      createdAtMs,
      modelId: identity.modelId,
      modelLabel: identity.label,
      uncachedInputTokens,
      cacheReadTokens,
      contextTokens,
      outputTokens,
      thinkingTokens: 0,
      responseTokens: outputTokens,
      cacheHitPct,
      ttftMs: null,
      genDurationMs: null,
      tps: null,
      cost: estimateStepCostUsd(identity.modelId, uncachedInputTokens, cacheReadTokens, outputTokens),
      toolNames,
      anomalies,
    });
  }

  return rows;
}

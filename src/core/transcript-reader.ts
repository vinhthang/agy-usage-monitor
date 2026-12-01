import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { estimateStepCostUsd, resolveModelIdentity } from './pricing.ts';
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
  tool_calls?: Array<{ name?: string; tool_name?: string }>;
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

    const anomalies: AnomalyFlag[] = [];
    if (contextTokens >= 20_000 && cacheHitPct < 20) anomalies.push('low_cache');
    if (contextTokens >= 150_000) anomalies.push('context_spike');
    if (prevContextTokens >= 80_000 && contextTokens <= prevContextTokens * 0.55) {
      anomalies.push('compaction');
    }
    prevContextTokens = contextTokens;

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

import { estimateStepCostUsd, resolveModelIdentity } from './pricing.ts';
import type {
  AgentDescriptor,
  AnomalyFlag,
  ModelIdentity,
  StepMetricsRow,
} from './types.ts';

export interface RawTrajectoryStep {
  type?: string;
  status?: string;
  metadata?: {
    createdAt?: string;
    viewableAt?: string;
    finishedGeneratingAt?: string;
    startedAt?: string;
    completedAt?: string;
    generatorModel?: string;
    modelUsage?: {
      model?: string;
      inputTokens?: string | number;
      cacheReadTokens?: string | number;
      outputTokens?: string | number;
      thinkingOutputTokens?: string | number;
      responseOutputTokens?: string | number;
    };
    internalMetadata?: {
      statusTransitions?: Array<{ updatedStatus?: string; timestamp?: string }>;
    };
  };
  plannerResponse?: {
    toolCalls?: Array<{ name?: string; toolName?: string }>;
  };
}

function parseIsoTimeMs(raw: unknown): number {
  if (typeof raw !== 'string' || !raw.trim()) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function findGeneratingTimestampMs(step: RawTrajectoryStep): number {
  const viewable = parseIsoTimeMs(step.metadata?.viewableAt);
  if (viewable > 0) return viewable;
  const transitions = step.metadata?.internalMetadata?.statusTransitions || [];
  for (const t of transitions) {
    if (String(t?.updatedStatus || '').includes('GENERATING')) {
      const ts = parseIsoTimeMs(t.timestamp);
      if (ts > 0) return ts;
    }
  }
  return 0;
}

export function extractTrajectoryStepMetrics(
  steps: RawTrajectoryStep[],
  agent: AgentDescriptor,
  dynamicModelMap?: ReadonlyMap<string, ModelIdentity>
): StepMetricsRow[] {
  const rows: StepMetricsRow[] = [];
  let prevContextTokens = 0;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (!step || typeof step !== 'object') continue;
    const mu = step.metadata?.modelUsage;
    if (!mu) continue;

    const uncachedInputTokens = Math.max(0, Number(mu.inputTokens || 0) || 0);
    const cacheReadTokens = Math.max(0, Number(mu.cacheReadTokens || 0) || 0);
    const contextTokens = uncachedInputTokens + cacheReadTokens;
    const outputTokens = Math.max(0, Number(mu.outputTokens || 0) || 0);
    const thinkingTokens = Math.max(0, Number(mu.thinkingOutputTokens || 0) || 0);
    const responseTokens = Math.max(
      0,
      Number(mu.responseOutputTokens ?? Math.max(0, outputTokens - thinkingTokens)) || 0
    );

    if (contextTokens === 0 && outputTokens === 0) continue;

    const rawModel = mu.model || step.metadata?.generatorModel || '';
    const identity = resolveModelIdentity(rawModel, dynamicModelMap);
    const cacheHitPct = contextTokens > 0 ? (cacheReadTokens / contextTokens) * 100 : 0;

    const createdAtMs = parseIsoTimeMs(step.metadata?.createdAt);
    const firstTokMs = findGeneratingTimestampMs(step);
    const finishedMs = parseIsoTimeMs(step.metadata?.finishedGeneratingAt || step.metadata?.completedAt);

    const ttftMs =
      createdAtMs > 0 && firstTokMs > createdAtMs ? firstTokMs - createdAtMs : null;
    const genAnchorMs = firstTokMs > 0 ? firstTokMs : createdAtMs;
    const genDurationMs =
      genAnchorMs > 0 && finishedMs > genAnchorMs ? finishedMs - genAnchorMs : null;
    const tps =
      genDurationMs !== null && genDurationMs >= 50 && outputTokens > 0
        ? outputTokens / (genDurationMs / 1000)
        : null;

    const toolNames = (step.plannerResponse?.toolCalls || [])
      .map((tc) => String(tc?.name || tc?.toolName || '').trim())
      .filter(Boolean);

    const anomalies: AnomalyFlag[] = [];
    if (contextTokens >= 20_000 && cacheHitPct < 20) anomalies.push('low_cache');
    if (ttftMs !== null && ttftMs >= 10_000) anomalies.push('slow_ttft');
    if (contextTokens >= 150_000) anomalies.push('context_spike');
    if (prevContextTokens >= 80_000 && contextTokens <= prevContextTokens * 0.55) {
      anomalies.push('compaction');
    }

    prevContextTokens = contextTokens;

    rows.push({
      stepKey: `${agent.id}:${i}`,
      stepIndex: i,
      agentId: agent.id,
      agentName: agent.name,
      isMainAgent: agent.isMain,
      type: String(step.type || 'PLANNER_RESPONSE'),
      status: String(step.status || 'DONE'),
      createdAtMs,
      modelId: identity.modelId,
      modelLabel: identity.label,
      uncachedInputTokens,
      cacheReadTokens,
      contextTokens,
      outputTokens,
      thinkingTokens,
      responseTokens,
      cacheHitPct,
      ttftMs,
      genDurationMs,
      tps,
      cost: estimateStepCostUsd(identity.modelId, uncachedInputTokens, cacheReadTokens, outputTokens),
      toolNames,
      anomalies,
    });
  }

  return rows;
}

export interface SessionStepSummary {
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
}

export function summarizeSessionSteps(rows: StepMetricsRow[]): SessionStepSummary {
  let totalUncachedInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let totalThinkingTokens = 0;
  let totalCostUsd = 0;
  let totalCacheSavedUsd = 0;
  let hasCost = false;

  let weightedTokens = 0;
  let weightedGenSec = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  const modelCounts = new Map<string, { count: number; label: string }>();

  for (const r of rows) {
    totalUncachedInputTokens += r.uncachedInputTokens;
    totalCacheReadTokens += r.cacheReadTokens;
    totalOutputTokens += r.outputTokens;
    totalThinkingTokens += r.thinkingTokens;

    if (r.cost) {
      totalCostUsd += r.cost.totalUsd;
      totalCacheSavedUsd += r.cost.cacheSavedUsd;
      hasCost = true;
    }
    if (!r.anomalies.includes('compaction') && r.genDurationMs && r.genDurationMs >= 50 && r.outputTokens > 0) {
      weightedTokens += r.outputTokens;
      weightedGenSec += r.genDurationMs / 1000;
    }
    if (!r.anomalies.includes('compaction') && r.ttftMs !== null) {
      ttftSum += r.ttftMs;
      ttftCount += 1;
    }
    if (r.modelId && r.modelId !== 'unknown') {
      const prev = modelCounts.get(r.modelId) || { count: 0, label: r.modelLabel };
      prev.count += 1;
      modelCounts.set(r.modelId, prev);
    }
  }

  const latest = rows.length > 0 ? rows[rows.length - 1] : null;
  let primaryModelId = latest?.modelId || 'unknown';
  let primaryModelLabel = latest?.modelLabel || 'Unknown';
  let bestCount = 0;
  for (const [id, info] of modelCounts.entries()) {
    if (info.count > bestCount) {
      bestCount = info.count;
      primaryModelId = id;
      primaryModelLabel = info.label;
    }
  }

  return {
    totalUncachedInputTokens,
    totalCacheReadTokens,
    totalOutputTokens,
    totalThinkingTokens,
    totalCostUsd: hasCost ? totalCostUsd : null,
    totalCacheSavedUsd: hasCost ? totalCacheSavedUsd : null,
    avgTps: weightedGenSec > 0 ? weightedTokens / weightedGenSec : null,
    avgTtftMs: ttftCount > 0 ? ttftSum / ttftCount : null,
    latestContextTokens: latest ? latest.contextTokens : 0,
    latestCacheHitPct: latest ? latest.cacheHitPct : null,
    primaryModelId,
    primaryModelLabel,
  };
}

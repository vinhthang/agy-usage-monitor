import { fmtDurationSec, fmtTokens, fmtUsd } from '../ui/format.ts';
import {
  findModelPricing,
  getModelCacheTtlSeconds,
  LONG_CONTEXT_THRESHOLD_TOKENS,
  resolveEffectiveTierRate,
} from './pricing.ts';
import type { TranscriptHintSummary } from './transcript-reader.ts';
import type {
  CacheTtlStatus,
  CompactionAdvice,
  ContextBucketId,
  ContextBucketShare,
  ContextInsights,
  SessionSummaryRecord,
  StepMetricsRow,
} from './types.ts';

function isNonGeminiWindow(modelId: string): boolean {
  const lower = String(modelId || '').toLowerCase();
  return (
    lower.includes('claude') ||
    lower.includes('opus') ||
    lower.includes('sonnet') ||
    lower.includes('gpt') ||
    lower.startsWith('o1') ||
    lower.startsWith('o3')
  );
}

export function computeCacheTtlStatus(latestStep: StepMetricsRow | null, nowMs = Date.now()): CacheTtlStatus | null {
  if (!latestStep) return null;
  const anchor = latestStep.finishedAtMs && latestStep.finishedAtMs > 0 ? latestStep.finishedAtMs : latestStep.createdAtMs;
  if (!anchor || anchor <= 0) return null;

  const ttlSeconds = getModelCacheTtlSeconds(latestStep.modelId);
  const elapsedSeconds = Math.max(0, Math.round((nowMs - anchor) / 1000));
  const remainingSeconds = Math.max(0, ttlSeconds - elapsedSeconds);
  const coolingThreshold = Math.max(20, Math.round(ttlSeconds * 0.25));
  const state: CacheTtlStatus['state'] =
    remainingSeconds === 0 ? 'expired' : remainingSeconds <= coolingThreshold ? 'cooling' : 'hot';

  return {
    modelId: latestStep.modelId,
    modelLabel: latestStep.modelLabel,
    ttlSeconds,
    elapsedSeconds,
    remainingSeconds,
    state,
  };
}

function distributeBuckets(totalTokens: number, weights: Record<ContextBucketId, number>): ContextBucketShare[] {
  const specs: Array<{ id: ContextBucketId; label: string }> = [
    { id: 'system_schemas', label: 'System, Rules & Tools' },
    { id: 'tool_outputs', label: 'Tool & File Outputs' },
    { id: 'assistant_thinking', label: 'Assistant & Thinking' },
    { id: 'subagent_msgs', label: 'Subagents & Swarm' },
    { id: 'user_prompts', label: 'User Prompts' },
  ];
  const weightSum = specs.reduce((acc, s) => acc + Math.max(0, weights[s.id]), 0);
  if (totalTokens <= 0 || weightSum <= 0) {
    return specs.map((s) => ({ id: s.id, label: s.label, tokens: 0, pct: 0 }));
  }

  const shares = specs.map((s) => {
    const ratio = Math.max(0, weights[s.id]) / weightSum;
    const tokens = Math.floor(totalTokens * ratio);
    return { id: s.id, label: s.label, tokens, pct: Number((ratio * 100).toFixed(1)) };
  });

  const assigned = shares.reduce((acc, s) => acc + s.tokens, 0);
  const remainder = totalTokens - assigned;
  if (remainder !== 0) {
    let maxIdx = 0;
    for (let i = 1; i < shares.length; i++) {
      if (shares[i].tokens > shares[maxIdx].tokens) maxIdx = i;
    }
    shares[maxIdx].tokens += remainder;
    shares[maxIdx].pct = Number(((shares[maxIdx].tokens / totalTokens) * 100).toFixed(1));
  }
  return shares;
}

function estimateBucketWeights(
  steps: StepMetricsRow[],
  hints?: TranscriptHintSummary | null
): Record<ContextBucketId, number> {
  const cb = hints?.charBuckets;
  const hintTotal = cb
    ? cb.systemAndSchemas + cb.toolOutputs + cb.assistantAndThinking + cb.subagentMsgs + cb.userPrompts
    : 0;
  if (cb && hintTotal > 0) {
    return {
      system_schemas: cb.systemAndSchemas > 0 ? cb.systemAndSchemas : Math.round(hintTotal * 0.14),
      tool_outputs: cb.toolOutputs,
      assistant_thinking: cb.assistantAndThinking,
      subagent_msgs: cb.subagentMsgs,
      user_prompts: cb.userPrompts,
    };
  }

  let toolCalls = 0;
  let assistantOut = 0;
  let subagentSteps = 0;
  for (const s of steps) {
    toolCalls += s.toolNames.length;
    assistantOut += s.outputTokens;
    if (!s.isMainAgent) subagentSteps += 1;
  }
  return {
    system_schemas: 15,
    tool_outputs: Math.max(25, Math.min(55, toolCalls * 4)),
    assistant_thinking: Math.max(15, Math.min(35, Math.round(assistantOut / 1000) + 12)),
    subagent_msgs: subagentSteps > 0 ? Math.min(20, subagentSteps * 3) : 0,
    user_prompts: 10,
  };
}

function computeCompactionAdvice(
  latest: StepMetricsRow,
  compactionThresholdTokens: number,
  cacheTtl: CacheTtlStatus | null
): CompactionAdvice {
  const ctx = latest.contextTokens;
  const rate = findModelPricing(latest.modelId);
  const postCompact = Math.min(Math.round(ctx * 0.28), 65_000);

  let estimatedRebuildCostUsd: number | null = null;
  let projectedSavedPerTurnUsd: number | null = null;
  let breakEvenTurns: number | null = null;

  if (rate && ctx > postCompact) {
    const currTier = resolveEffectiveTierRate(rate, ctx);
    const postTier = resolveEffectiveTierRate(rate, postCompact);
    const summaryOut = Math.min(postCompact, 4_000);
    const rebuildUsd =
      (ctx / 1_000_000) * currTier.cacheRead +
      (summaryOut / 1_000_000) * currTier.output +
      (postCompact / 1_000_000) * postTier.input;
    const hit = Math.max(0.2, Math.min(0.95, latest.cacheHitPct / 100));
    const currPerMTok = hit * currTier.cacheRead + (1 - hit) * currTier.input;
    const postPerMTok = hit * postTier.cacheRead + (1 - hit) * postTier.input;
    const savedPerTurn = Math.max(0, (ctx / 1_000_000) * currPerMTok - (postCompact / 1_000_000) * postPerMTok);
    estimatedRebuildCostUsd = rebuildUsd;
    projectedSavedPerTurnUsd = savedPerTurn;
    breakEvenTurns = savedPerTurn > 0 ? Math.max(1, Math.ceil(rebuildUsd / savedPerTurn)) : null;
  }

  const nearLimit = ctx >= compactionThresholdTokens * 0.85;
  const over200k = ctx > LONG_CONTEXT_THRESHOLD_TOKENS;
  const coldCache = cacheTtl?.state === 'expired' || latest.cacheHitPct < 75;
  const recommended =
    ctx >= 50_000 && (nearLimit || (over200k && (coldCache || (breakEvenTurns !== null && breakEvenTurns <= 6))));

  let reason = `Keep going — cache ${latest.cacheHitPct.toFixed(0)}% hot`;
  if (nearLimit) {
    reason = `Near ${fmtTokens(compactionThresholdTokens)} auto-compact limit — compact or handoff`;
  } else if (recommended) {
    reason = `In >200k tier (2x rate)${breakEvenTurns !== null ? ` · break-even ${breakEvenTurns} turns` : ''}`;
  } else if (breakEvenTurns !== null) {
    reason = `${reason} · compact break-even ${breakEvenTurns} turns`;
  }

  return {
    recommended,
    reason,
    breakEvenTurns,
    estimatedRebuildCostUsd,
    projectedSavedPerTurnUsd,
  };
}

export function buildContextInsights(params: {
  steps: StepMetricsRow[];
  hints?: TranscriptHintSummary | null;
  nowMs?: number;
}): ContextInsights | null {
  const { steps, hints, nowMs = Date.now() } = params;
  if (!steps.length) return null;

  const mainSteps = steps.filter((s) => s.isMainAgent);
  const pool = mainSteps.length > 0 ? mainSteps : steps;
  const latest = pool[pool.length - 1];
  if (!latest || latest.contextTokens <= 0) return null;

  const nonGemini = isNonGeminiWindow(latest.modelId);
  const windowLimitTokens = nonGemini ? 200_000 : 1_000_000;
  const compactionThresholdTokens = nonGemini ? 170_000 : 512_000;
  const cacheTtl = computeCacheTtlStatus(latest, nowMs);

  return {
    latestContextTokens: latest.contextTokens,
    windowLimitTokens,
    longContextCliffTokens: LONG_CONTEXT_THRESHOLD_TOKENS,
    compactionThresholdTokens,
    inLongContextTier: latest.contextTokens > LONG_CONTEXT_THRESHOLD_TOKENS,
    cacheTtl,
    buckets: distributeBuckets(latest.contextTokens, estimateBucketWeights(steps, hints)),
    compaction: computeCompactionAdvice(latest, compactionThresholdTokens, cacheTtl),
  };
}

export function exportHandoffMarkdown(params: {
  session: SessionSummaryRecord | null;
  steps: StepMetricsRow[];
  hints?: TranscriptHintSummary | null;
  insights?: ContextInsights | null;
  activeSubagents?: string[];
  nowMs?: number;
}): string {
  const { session, steps, hints, activeSubagents = [], nowMs = Date.now() } = params;
  const insights = params.insights ?? buildContextInsights({ steps, hints, nowMs });
  const lines: string[] = [];

  lines.push(`# Session Handoff: ${session?.title || 'Antigravity Session'}`);
  if (session) {
    lines.push(`- Workspace: \`${session.workspace || 'N/A'}\` | Model: ${session.primaryModelLabel}`);
    lines.push(
      `- Context: ${fmtTokens(session.latestContextTokens)} (${session.latestCacheHitPct !== null ? `${session.latestCacheHitPct.toFixed(0)}% cache` : 'N/A'}) | Est. Cost: ${fmtUsd(session.totalCostUsd)}`
    );
  }
  if (insights) {
    const ttlTxt = insights.cacheTtl ? `${insights.cacheTtl.state} (${fmtDurationSec(insights.cacheTtl.remainingSeconds)})` : 'N/A';
    lines.push(`- Cache TTL: ${ttlTxt} | Compaction Advice: ${insights.compaction.reason}`);
  }
  if (hints?.recentUserRequests.length) {
    lines.push('', '## Recent Goals');
    for (const req of hints.recentUserRequests) lines.push(`- ${req}`);
  }
  if (hints?.touchedFiles.length) {
    lines.push('', '## Touched Files');
    for (const f of hints.touchedFiles) lines.push(`- \`${f}\``);
  }
  if (activeSubagents.length > 0) {
    lines.push('', '## Active Subagents');
    for (const sub of activeSubagents) lines.push(`- ${sub}`);
  }
  return lines.join('\n');
}

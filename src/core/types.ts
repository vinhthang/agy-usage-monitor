export type MonitorTab = 'overview' | 'steps' | 'analytics' | 'safety';
export type HistoryRange = '1d' | '7d' | '14d' | '30d' | 'all';
export type AnomalyFlag =
  | 'low_cache'
  | 'cache_ttl_expired'
  | 'model_switch_miss'
  | 'post_compact_rebuild'
  | 'slow_ttft'
  | 'context_spike'
  | 'compaction';

export interface ModelIdentity {
  rawModel: string;
  modelId: string;
  label: string;
  family: 'gemini' | 'claude' | 'gpt' | 'unknown';
}

export interface TieredRate {
  /** USD per 1M uncached input tokens */
  input: number;
  /** USD per 1M cache-read tokens */
  cacheRead: number;
  /** USD per 1M output/thinking tokens */
  output: number;
}

export interface ModelPricingRate extends TieredRate {
  family: 'gemini' | 'claude' | 'gpt';
  label: string;
  above200k?: TieredRate;
}

export interface ModelUsageSlice {
  modelId: string;
  label: string;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
  steps: number;
}

export interface DailyUsageSlice {
  dateKey: string;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface CacheTtlStatus {
  modelId: string;
  modelLabel: string;
  ttlSeconds: number;
  elapsedSeconds: number;
  remainingSeconds: number;
  state: 'hot' | 'cooling' | 'expired';
}

export type ContextBucketId =
  | 'system_schemas'
  | 'tool_outputs'
  | 'assistant_thinking'
  | 'subagent_msgs'
  | 'user_prompts';

export interface ContextBucketShare {
  id: ContextBucketId;
  label: string;
  tokens: number;
  pct: number;
}

export interface CompactionAdvice {
  recommended: boolean;
  reason: string;
  breakEvenTurns: number | null;
  estimatedRebuildCostUsd: number | null;
  projectedSavedPerTurnUsd: number | null;
}

export interface ContextInsights {
  latestContextTokens: number;
  windowLimitTokens: number;
  longContextCliffTokens: number;
  compactionThresholdTokens: number;
  inLongContextTier: boolean;
  cacheTtl: CacheTtlStatus | null;
  buckets: ContextBucketShare[];
  compaction: CompactionAdvice;
}

export interface StepCostBreakdown {
  totalUsd: number;
  inputUsd: number;
  cacheReadUsd: number;
  outputUsd: number;
  cacheSavedUsd: number;
}

export interface AgentDescriptor {
  id: string;
  name: string;
  role: string;
  isMain: boolean;
}

export interface StepMetricsRow {
  stepKey: string;
  stepIndex: number;
  agentId: string;
  agentName: string;
  isMainAgent: boolean;
  type: string;
  status: string;
  createdAtMs: number;
  finishedAtMs?: number;
  modelId: string;
  modelLabel: string;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  contextTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  responseTokens: number;
  cacheHitPct: number;
  ttftMs: number | null;
  genDurationMs: number | null;
  tps: number | null;
  cost: StepCostBreakdown | null;
  toolNames: string[];
  anomalies: AnomalyFlag[];
}

export interface QuotaWindowBucket {
  bucketId: string;
  window: '5h' | 'weekly';
  label: string;
  remainingPct: number;
  disabled: boolean;
  description: string;
  resetTimeIso: string | null;
  resetInSeconds: number | null;
  windowDurationSec: number;
  expectedRemainingPct: number | null;
  paceDeltaPct: number | null;
}

export interface QuotaPoolSummary {
  poolId: string;
  label: string;
  remainingPct: number;
  resetTimeIso: string | null;
  resetInSeconds: number | null;
  windowDurationSec: number;
  expectedRemainingPct: number | null;
  paceDeltaPct: number | null;
  fiveHour: QuotaWindowBucket | null;
  weekly: QuotaWindowBucket | null;
  buckets: QuotaWindowBucket[];
  models: string[];
  burnRatePctPerHour?: number | null;
  exhaustsInSeconds?: number | null;
  staleAgeSeconds?: number | null;
}

export interface PlanCreditsSummary {
  planName: string;
  teamsTier: string;
  availablePromptCredits: number | null;
  monthlyPromptCredits: number | null;
  availableFlowCredits: number | null;
  monthlyFlowCredits: number | null;
}

export interface SessionSummaryRecord {
  conversationId: string;
  title: string;
  status: string;
  workspace: string;
  stepCount: number;
  lastModifiedMs: number;
  lastUserInputMs: number;
  subagentCount: number;
  childIds: string[];
  agentName: string;
  parentConversationId: string;
  nestingDepth: number;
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

export interface SafetyMonitorEvent {
  timestampMs: number;
  source: 'desktop' | 'cli';
  monitor: string;
  model: string;
  triggered: boolean;
  reason: string;
  durationMs: number | null;
}

export interface SafetyMonitorSummary {
  sourcesScanned: number;
  toolSafetyChecks: number;
  toolSafetyTriggered: number;
  flashLiteRuns: number;
  flashLiteSkipped: number;
  heavyRiskRuns: number;
  heavyRiskTriggered: number;
  rateLimit429Count: number;
  recentEvents: SafetyMonitorEvent[];
  logPaths: string[];
}

export interface DailySeriesPoint {
  dateKey: string;
  tokens: number;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
  sessions: number;
}

export interface RankedUsageRow {
  key: string;
  label: string;
  tokens: number;
  cacheReadTokens: number;
  costUsd: number;
  count: number;
}

export interface AnalyticsSummary {
  range: HistoryRange;
  totalTokens: number;
  totalUncachedInputTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  cacheSavingsUsd: number;
  overallCacheHitPct: number;
  sessionCount: number;
  dailySeries: DailySeriesPoint[];
  heatmapDays: DailySeriesPoint[];
  topModels: RankedUsageRow[];
  topWorkspaces: RankedUsageRow[];
  topSessions: RankedUsageRow[];
}

export interface DashboardSnapshot {
  generatedAtMs: number;
  lsConnected: boolean;
  lsError: string | null;
  sqliteConnected: boolean;
  selectedConversationId: string | null;
  activeSession: SessionSummaryRecord | null;
  agents: AgentDescriptor[];
  steps: StepMetricsRow[];
  totalStepsCount: number;
  sessions: SessionSummaryRecord[];
  quotaPools: QuotaPoolSummary[];
  quotaStale?: boolean;
  quotaFetchedAtMs?: number | null;
  planCredits: PlanCreditsSummary | null;
  analytics: AnalyticsSummary;
  safety: SafetyMonitorSummary;
  contextInsights?: ContextInsights | null;
}

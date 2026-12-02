import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildAnalyticsSummary, exportSessionMarkdown, normalizeRange } from './analytics.ts';
import { buildContextInsights, exportHandoffMarkdown } from './context-insights.ts';
import { LsClient } from './ls-client.ts';
import { buildDynamicModelMap, type ClientModelConfigLike } from './pricing.ts';
import { buildQuotaPools, buildQuotaPoolsFromSummary } from './quota-pools.ts';
import { QuotaVelocityTracker } from './quota-tracker.ts';
import { SafetyLogScanner } from './safety-scanner.ts';
import { SqliteTrajectoryLedger } from './sqlite-ledger.ts';
import { extractTrajectoryStepMetrics, summarizeSessionSteps } from './step-metrics.ts';
import {
  isValidConversationId,
  readTranscriptHints,
  readTranscriptSteps,
  resolveSafeTranscriptPath,
  type TranscriptHintSummary,
} from './transcript-reader.ts';
import type {
  AgentDescriptor,
  DashboardSnapshot,
  HistoryRange,
  ModelIdentity,
  PlanCreditsSummary,
  SessionSummaryRecord,
  StepMetricsRow,
} from './types.ts';

export { exportSessionMarkdown };

const MAX_SNAPSHOT_STEPS = 300;
const MAX_SNAPSHOT_SESSIONS = 100;

export interface SnapshotQuery {
  conversationId?: string;
  range?: HistoryRange;
  agentFilter?: string;
}

export class UsageAggregator {
  private readonly lsClient: LsClient;
  private readonly ledger: SqliteTrajectoryLedger;
  private readonly safetyScanner: SafetyLogScanner;
  private readonly quotaTracker: QuotaVelocityTracker;
  private readonly brainDir: string;

  constructor(options: {
    lsClient?: LsClient;
    ledger?: SqliteTrajectoryLedger;
    safetyScanner?: SafetyLogScanner;
    quotaTracker?: QuotaVelocityTracker;
    brainDir?: string;
    dataDir?: string;
  } = {}) {
    const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
    this.brainDir = options.brainDir || join(geminiDir, 'antigravity', 'brain');
    this.lsClient = options.lsClient || new LsClient();
    this.ledger = options.ledger || new SqliteTrajectoryLedger({ brainDir: this.brainDir, dataDir: options.dataDir });
    this.safetyScanner = options.safetyScanner || new SafetyLogScanner();
    this.quotaTracker = options.quotaTracker || new QuotaVelocityTracker({ dataDir: options.dataDir });
  }

  private async loadAgentSteps(
    sessionId: string,
    agent: AgentDescriptor,
    dynamicMap: ReadonlyMap<string, ModelIdentity>,
    lsConnected: boolean
  ): Promise<StepMetricsRow[]> {
    if (lsConnected) {
      try {
        const res = await this.lsClient.getCascadeTrajectory(sessionId);
        const rawSteps = res?.trajectory?.steps;
        if (Array.isArray(rawSteps) && rawSteps.length > 0) {
          return extractTrajectoryStepMetrics(rawSteps, agent, dynamicMap);
        }
      } catch {
        // Fall back to local transcript.jsonl when trajectory isn't loaded in LS memory
      }
    }
    const txPath = resolveSafeTranscriptPath(this.brainDir, sessionId);
    if (!txPath) return [];
    return readTranscriptSteps(txPath, agent, dynamicMap);
  }

  async getSnapshot(query: SnapshotQuery = {}): Promise<DashboardSnapshot> {
    const nowMs = Date.now();
    const range = normalizeRange(query.range);

    let lsConnected = false;
    let lsError: string | null = null;
    let configs: ClientModelConfigLike[] = [];
    let planCredits: PlanCreditsSummary | null = null;
    let quotaSummary: Awaited<ReturnType<LsClient['retrieveUserQuotaSummary']>> | null = null;

    const [userResSettled, quotaSummarySettled] = await Promise.allSettled([
      this.lsClient.getUserStatus(),
      this.lsClient.retrieveUserQuotaSummary(),
    ]);

    if (userResSettled.status === 'fulfilled') {
      const userRes = userResSettled.value;
      lsConnected = true;
      configs = userRes?.userStatus?.cascadeModelConfigData?.clientModelConfigs || [];
      const ps = userRes?.userStatus?.planStatus;
      if (ps) {
        planCredits = {
          planName: String(ps.planInfo?.planName || ''),
          teamsTier: String(ps.planInfo?.teamsTier || ''),
          availablePromptCredits: ps.availablePromptCredits ?? null,
          monthlyPromptCredits: ps.planInfo?.monthlyPromptCredits ?? null,
          availableFlowCredits: ps.availableFlowCredits ?? null,
          monthlyFlowCredits: ps.planInfo?.monthlyFlowCredits ?? null,
        };
      }
    } else {
      const err = userResSettled.reason;
      lsError = err instanceof Error ? err.message : String(err);
    }

    if (quotaSummarySettled.status === 'fulfilled') {
      quotaSummary = quotaSummarySettled.value;
      lsConnected = true;
    }

    const dynamicMap = buildDynamicModelMap(configs);
    const summaryPools = buildQuotaPoolsFromSummary(quotaSummary, nowMs);
    const rawPools = summaryPools.length > 0 ? summaryPools : buildQuotaPools(configs, nowMs);
    const trackedQuota = this.quotaTracker.recordAndEnrich(rawPools, nowMs);
    const quotaPools = trackedQuota.pools;
    const { sqliteConnected, roots, allById, childrenByParent } = this.ledger.listSessions(dynamicMap);

    const requestedId = String(query.conversationId || '').trim();
    const selectedRoot =
      (requestedId && (allById.get(requestedId) || roots.find((r) => r.conversationId === requestedId))) ||
      roots.find((r) => r.status.includes('RUNNING')) ||
      roots[0] ||
      null;

    const agents: AgentDescriptor[] = [];
    const allSteps: StepMetricsRow[] = [];
    let activeSession: SessionSummaryRecord | null = selectedRoot ? { ...selectedRoot } : null;

    if (selectedRoot) {
      const mainAgent: AgentDescriptor = {
        id: selectedRoot.conversationId,
        name: selectedRoot.agentName || 'Main Agent',
        role: 'coordinator',
        isMain: true,
      };
      agents.push(mainAgent);
      const children = childrenByParent.get(selectedRoot.conversationId) || [];
      const loadTargets: Array<{ id: string; agent: AgentDescriptor }> = [
        { id: selectedRoot.conversationId, agent: mainAgent },
      ];
      for (const ch of children) {
        const desc: AgentDescriptor = {
          id: ch.conversationId,
          name: ch.agentName || ch.title || ch.conversationId.slice(0, 8),
          role: ch.agentName || 'subagent',
          isMain: false,
        };
        agents.push(desc);
        loadTargets.push({ id: ch.conversationId, agent: desc });
      }

      const loadedLists = await Promise.all(
        loadTargets.map((t) => this.loadAgentSteps(t.id, t.agent, dynamicMap, lsConnected))
      );

      for (let idx = 0; idx < loadTargets.length; idx++) {
        const targetSteps = loadedLists[idx];
        allSteps.push(...targetSteps);
        if (targetSteps.length > 0) {
          const sum = summarizeSessionSteps(targetSteps);
          const rec = allById.get(loadTargets[idx].id);
          this.ledger.updateCachedMetrics(loadTargets[idx].id, {
            stepCount: rec?.stepCount ?? targetSteps.length,
            lastModifiedMs: rec?.lastModifiedMs ?? nowMs,
            ...sum,
          });
        }
      }
      this.ledger.saveCache();

      allSteps.sort((a, b) => a.createdAtMs - b.createdAtMs || a.stepIndex - b.stepIndex);
    }

    const agentFilter = String(query.agentFilter || '').trim();
    const filteredSteps = agentFilter ? allSteps.filter((s) => s.agentId === agentFilter) : allSteps;
    let hints: TranscriptHintSummary | null = null;
    if (selectedRoot) {
      const hintTargetId = agentFilter && allById.has(agentFilter) ? agentFilter : selectedRoot.conversationId;
      const txPath = resolveSafeTranscriptPath(this.brainDir, hintTargetId);
      if (txPath) hints = readTranscriptHints(txPath);
      const summarySteps = agentFilter ? filteredSteps : allSteps;
      if (summarySteps.length > 0) {
        activeSession = {
          ...selectedRoot,
          ...summarizeSessionSteps(summarySteps),
        };
      } else if (allSteps.length > 0) {
        activeSession = {
          ...selectedRoot,
          ...summarizeSessionSteps([]),
        };
      }
    }
    const contextInsights = buildContextInsights({ steps: filteredSteps, hints, nowMs });
    const totalStepsCount = filteredSteps.length;
    const cappedSteps =
      filteredSteps.length > MAX_SNAPSHOT_STEPS
        ? filteredSteps.slice(filteredSteps.length - MAX_SNAPSHOT_STEPS)
        : filteredSteps;

    return {
      generatedAtMs: nowMs,
      lsConnected,
      lsError,
      sqliteConnected,
      selectedConversationId: selectedRoot?.conversationId ?? null,
      activeSession,
      agents,
      steps: cappedSteps,
      totalStepsCount,
      sessions: roots.slice(0, MAX_SNAPSHOT_SESSIONS),
      quotaPools,
      quotaStale: trackedQuota.stale,
      quotaFetchedAtMs: trackedQuota.fetchedAtMs,
      planCredits,
      analytics: buildAnalyticsSummary(roots, allById, range, nowMs),
      safety: this.safetyScanner.scan(),
      contextInsights,
    };
  }

  async exportHandoff(query: SnapshotQuery = {}): Promise<string> {
    const snap = await this.getSnapshot(query);
    const filterId = String(query.agentFilter || '').trim();
    const targetId = filterId && isValidConversationId(filterId) ? filterId : snap.selectedConversationId;
    const txPath = targetId ? resolveSafeTranscriptPath(this.brainDir, targetId) : null;
    const hints = txPath ? readTranscriptHints(txPath) : null;
    const activeSubs = snap.agents.filter((a) => !a.isMain).map((a) => a.name);
    return exportHandoffMarkdown({
      session: snap.activeSession,
      steps: snap.steps,
      hints,
      insights: snap.contextInsights,
      activeSubagents: activeSubs,
      nowMs: snap.generatedAtMs,
    });
  }
}

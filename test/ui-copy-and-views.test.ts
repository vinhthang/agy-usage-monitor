import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DashboardSnapshot, SessionSummaryRecord } from '../src/core/types.ts';
import {
  fmtDurationSec,
  formatAnomalyLabel,
  formatPaceBadge,
  formatQuotaHeadline,
  formatSafetyMonitorName,
} from '../src/ui/format.ts';
import { renderOverview, renderSafety, renderSteps, type ViewState } from '../src/ui/views.ts';
import { filterSessionsForModal } from '../src/ui/session-modal.ts';

function makeSnapshot(): DashboardSnapshot {
  const session: SessionSummaryRecord = {
    conversationId: 'conv-1234',
    title: 'Refactor Auth Pipeline',
    status: 'CASCADE_RUN_STATUS_RUNNING',
    workspace: 'my-app',
    stepCount: 8,
    lastModifiedMs: Date.now() - 120_000,
    lastUserInputMs: Date.now() - 120_000,
    subagentCount: 1,
    childIds: ['sub-1'],
    agentName: '',
    parentConversationId: '',
    nestingDepth: 0,
    totalUncachedInputTokens: 12000,
    totalCacheReadTokens: 48000,
    totalOutputTokens: 1500,
    totalThinkingTokens: 400,
    totalCostUsd: 0.045,
    totalCacheSavedUsd: 0.08,
    avgTps: 94.2,
    avgTtftMs: 1240,
    latestContextTokens: 60000,
    latestCacheHitPct: 80,
    primaryModelId: 'gemini-4-neon-high',
    primaryModelLabel: 'Gemini 4 Neon (High)',
  };

  return {
    generatedAtMs: Date.now(),
    lsConnected: true,
    lsError: null,
    sqliteConnected: true,
    selectedConversationId: 'conv-1234',
    activeSession: session,
    agents: [
      { id: 'conv-1234', name: 'Main Agent', role: 'coordinator', isMain: true },
      { id: 'sub-1', name: 'research', role: 'research', isMain: false },
    ],
    steps: [
      {
        stepKey: 'conv-1234:1',
        stepIndex: 1,
        agentId: 'conv-1234',
        agentName: 'Main Agent',
        isMainAgent: true,
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'DONE',
        createdAtMs: Date.now() - 60_000,
        modelId: 'gemini-4-neon-high',
        modelLabel: 'Gemini 4 Neon (High)',
        uncachedInputTokens: 12000,
        cacheReadTokens: 48000,
        contextTokens: 60000,
        outputTokens: 1500,
        thinkingTokens: 400,
        responseTokens: 1100,
        cacheHitPct: 80,
        ttftMs: 1240,
        genDurationMs: 2000,
        tps: 94.2,
        cost: { totalUsd: 0.045, inputUsd: 0.02, cacheReadUsd: 0.01, outputUsd: 0.015, cacheSavedUsd: 0.08 },
        toolNames: ['read_file'],
        anomalies: ['low_cache', 'slow_ttft', 'context_spike', 'compaction'],
      },
    ],
    totalStepsCount: 1,
    sessions: [
      session,
      {
        ...session,
        conversationId: 'conv-5678',
        title: 'Debug Payments Webhook',
        workspace: 'billing-svc',
        primaryModelLabel: 'Claude Opus 5.5 (High)',
        status: 'CASCADE_RUN_STATUS_IDLE',
      },
    ],
    quotaPools: [
      {
        poolId: 'gemini-4',
        label: 'Gemini 4',
        remainingPct: 50.1,
        resetTimeIso: '2026-12-03T07:47:13Z',
        resetInSeconds: 180000,
        windowDurationSec: 604800,
        expectedRemainingPct: 29.8,
        paceDeltaPct: 20.3,
        fiveHour: {
          bucketId: 'gemini-5h',
          window: '5h',
          label: '5-Hour',
          remainingPct: 92.2,
          disabled: false,
          description: '',
          resetTimeIso: '2026-12-01T05:00:00Z',
          resetInSeconds: 2940,
          windowDurationSec: 18000,
          expectedRemainingPct: 16.4,
          paceDeltaPct: 75.8,
        },
        weekly: {
          bucketId: 'gemini-weekly',
          window: 'weekly',
          label: 'Weekly',
          remainingPct: 50.1,
          disabled: false,
          description: '',
          resetTimeIso: '2026-12-03T07:47:13Z',
          resetInSeconds: 180000,
          windowDurationSec: 604800,
          expectedRemainingPct: 29.8,
          paceDeltaPct: 20.3,
        },
        buckets: [
          {
            bucketId: 'gemini-5h',
            window: '5h',
            label: '5-Hour',
            remainingPct: 92.2,
            disabled: false,
            description: '',
            resetTimeIso: '2026-12-01T05:00:00Z',
            resetInSeconds: 2940,
            windowDurationSec: 18000,
            expectedRemainingPct: 16.4,
            paceDeltaPct: 75.8,
          },
          {
            bucketId: 'gemini-weekly',
            window: 'weekly',
            label: 'Weekly',
            remainingPct: 50.1,
            disabled: false,
            description: '',
            resetTimeIso: '2026-12-03T07:47:13Z',
            resetInSeconds: 180000,
            windowDurationSec: 604800,
            expectedRemainingPct: 29.8,
            paceDeltaPct: 20.3,
          },
        ],
        models: ['Gemini 4 Neon (High)'],
      },
      {
        poolId: 'claude-gpt',
        label: 'Claude & GPT',
        remainingPct: 0,
        resetTimeIso: '2026-12-03T07:47:36Z',
        resetInSeconds: 180000,
        windowDurationSec: 604800,
        expectedRemainingPct: 29.8,
        paceDeltaPct: -29.8,
        fiveHour: {
          bucketId: '3p-5h',
          window: '5h',
          label: '5-Hour',
          remainingPct: 100,
          disabled: true,
          description: '',
          resetTimeIso: null,
          resetInSeconds: null,
          windowDurationSec: 18000,
          expectedRemainingPct: null,
          paceDeltaPct: null,
        },
        weekly: {
          bucketId: '3p-weekly',
          window: 'weekly',
          label: 'Weekly',
          remainingPct: 0,
          disabled: false,
          description: '',
          resetTimeIso: '2026-12-03T07:47:36Z',
          resetInSeconds: 180000,
          windowDurationSec: 604800,
          expectedRemainingPct: 29.8,
          paceDeltaPct: -29.8,
        },
        buckets: [
          {
            bucketId: '3p-5h',
            window: '5h',
            label: '5-Hour',
            remainingPct: 100,
            disabled: true,
            description: '',
            resetTimeIso: null,
            resetInSeconds: null,
            windowDurationSec: 18000,
            expectedRemainingPct: null,
            paceDeltaPct: null,
          },
          {
            bucketId: '3p-weekly',
            window: 'weekly',
            label: 'Weekly',
            remainingPct: 0,
            disabled: false,
            description: '',
            resetTimeIso: '2026-12-03T07:47:36Z',
            resetInSeconds: 180000,
            windowDurationSec: 604800,
            expectedRemainingPct: 29.8,
            paceDeltaPct: -29.8,
          },
        ],
        models: ['Claude Opus 5.5'],
      },
    ],
    planCredits: {
      planName: 'Pro',
      teamsTier: 'TEAMS_TIER_PRO',
      availablePromptCredits: 500,
      monthlyPromptCredits: 50000,
      availableFlowCredits: 100,
      monthlyFlowCredits: 150000,
    },
    analytics: {
      range: '7d',
      totalTokens: 61500,
      totalUncachedInputTokens: 12000,
      totalCacheReadTokens: 48000,
      totalOutputTokens: 1500,
      totalCostUsd: 0.045,
      cacheSavingsUsd: 0.08,
      overallCacheHitPct: 80,
      sessionCount: 2,
      dailySeries: [],
      heatmapDays: [],
      topModels: [],
      topWorkspaces: [],
      topSessions: [],
    },
    safety: {
      sourcesScanned: 2,
      toolSafetyChecks: 1740,
      toolSafetyTriggered: 1,
      flashLiteRuns: 1766,
      flashLiteSkipped: 857,
      heavyRiskRuns: 137,
      heavyRiskTriggered: 2,
      rateLimit429Count: 0,
      recentEvents: [
        {
          timestampMs: Date.now() - 30_000,
          source: 'desktop',
          monitor: 'agy_tool_safety',
          model: 'rule',
          triggered: true,
          reason: 'blocked',
          durationMs: 2.1,
        },
        {
          timestampMs: Date.now() - 25_000,
          source: 'desktop',
          monitor: 'sir_flash_lite',
          model: 'flash_lite',
          triggered: true,
          reason: 'escalated to deep review',
          durationMs: 35,
        },
        {
          timestampMs: Date.now() - 20_000,
          source: 'desktop',
          monitor: 'severe_internal_risks_agy',
          model: 'sonar',
          triggered: false,
          reason: 'clear',
          durationMs: null,
        },
      ],
      logPaths: [],
    },
  };
}

describe('UI copy polish & session modal filtering', () => {
  it('formats anomaly flags, pace badges, and safety monitor names cleanly', () => {
    assert.equal(formatAnomalyLabel('low_cache'), 'Low Cache');
    assert.equal(formatAnomalyLabel('cache_ttl_expired'), 'TTL Expired');
    assert.equal(formatAnomalyLabel('model_switch_miss'), 'Model Switch');
    assert.equal(formatAnomalyLabel('post_compact_rebuild'), 'Post-Compact');
    assert.equal(formatAnomalyLabel('slow_ttft'), 'Slow TTFT');
    assert.equal(formatAnomalyLabel('context_spike'), 'Context Spike');
    assert.equal(formatAnomalyLabel('compaction'), 'Compacted');

    assert.equal(formatPaceBadge(20)?.label, 'Under pace');
    assert.equal(formatPaceBadge(0)?.label, 'On pace');
    assert.equal(formatPaceBadge(-12)?.label, 'Burning fast');

    assert.equal(formatSafetyMonitorName('agy_tool_safety'), 'Tool Safety Gate');
    assert.equal(formatSafetyMonitorName('sir_flash_lite'), 'Flash-Lite Pre-check');
    assert.equal(formatSafetyMonitorName('severe_internal_risks_agy'), 'Deep Risk Review');

    assert.equal(fmtDurationSec(45), '45s');
    assert.equal(fmtDurationSec(0), '0s');
    assert.equal(fmtDurationSec(15300), '4h 15m');
  });

  it('renders human-readable labels across overview, steps, and safety without internal jargon', () => {
    const snap = makeSnapshot();
    const st: ViewState = {
      range: '7d',
      stepSearch: '',
      stepFilter: 'all',
      sortKey: 'stepIndex',
      sortDesc: true,
    };

    const overviewHtml = renderOverview(snap);
    assert.ok(overviewHtml.includes('Under pace'));
    assert.ok(overviewHtml.includes('5-Hour Limit'));
    assert.ok(overviewHtml.includes('Weekly Limit'));
    assert.ok(overviewHtml.includes('Paused (weekly limit reached)'));
    assert.ok(overviewHtml.includes('49m 92% · 2d 2h 50%'));
    assert.equal(overviewHtml.includes('pace +78.9%'), false);
    assert.equal(overviewHtml.includes('(coordinator)'), false);
    assert.equal(overviewHtml.includes('research (research)'), false);

    const headline = formatQuotaHeadline(snap.quotaPools);
    assert.equal(headline.text, '49m 92% · 2d 2h 50%');
    assert.equal(headline.fiveHourLabel, '49m');
    assert.equal(headline.weeklyLabel, '2d 2h');

    const longWin = formatQuotaHeadline([
      {
        ...snap.quotaPools[0],
        fiveHour: { ...snap.quotaPools[0].fiveHour!, resetInSeconds: 15300 },
        weekly: { ...snap.quotaPools[0].weekly!, resetInSeconds: 266400 },
      },
    ]);
    assert.equal(longWin.text, '4h 15m 92% · 3d 2h 50%');
    assert.equal(longWin.fiveHourLabel, '4h 15m');
    assert.equal(longWin.weeklyLabel, '3d 2h');

    const noWkReset = formatQuotaHeadline([
      {
        ...snap.quotaPools[0],
        fiveHour: { ...snap.quotaPools[0].fiveHour!, resetInSeconds: 15300 },
        weekly: { ...snap.quotaPools[0].weekly!, resetInSeconds: null },
      },
    ]);
    assert.equal(noWkReset.text, '4h 15m 92% · Wk 50%');
    assert.equal(noWkReset.weeklyLabel, 'Wk');

    const stepsHtml = renderSteps(snap, st);
    assert.ok(stepsHtml.includes('Low Cache'));
    assert.ok(stepsHtml.includes('data-step-filter="cache_ttl_expired"'));
    assert.ok(stepsHtml.includes('TTL Expired'));
    assert.ok(stepsHtml.includes('Model Switch'));
    assert.ok(stepsHtml.includes('Post-Compact'));
    assert.ok(stepsHtml.includes('Slow TTFT'));
    assert.ok(stepsHtml.includes('Context Spike'));
    assert.ok(stepsHtml.includes('Compacted'));
    assert.equal(stepsHtml.includes('>low_cache<'), false);
    assert.equal(stepsHtml.includes('>slow_ttft<'), false);

    const safetyHtml = renderSafety(snap);
    assert.ok(safetyHtml.includes('Tool Safety Gate'));
    assert.ok(safetyHtml.includes('Deep Risk Review'));
    assert.ok(safetyHtml.includes('<span class="badge bad">Blocked</span>'));
    assert.ok(safetyHtml.includes('<span class="badge warn">Escalated</span>'));
    assert.ok(safetyHtml.includes('<span class="badge ok">Clear</span>'));
    assert.equal(safetyHtml.includes('PRAGMA query_only'), false);
    assert.equal(safetyHtml.includes('heavy trig'), false);
  });

  it('filters sessions by title, workspace, model, and id case-insensitively', () => {
    const snap = makeSnapshot();
    assert.equal(filterSessionsForModal(snap.sessions, '').length, 2);
    assert.equal(filterSessionsForModal(snap.sessions, 'billing-svc').length, 1);
    assert.equal(filterSessionsForModal(snap.sessions, 'opus').length, 1);
    assert.equal(filterSessionsForModal(snap.sessions, 'CONV-5678').length, 1);
  });

  it('renders Context X-Ray, Cache TTL, /compact advice, Quota Runway, and Stale badge cleanly', () => {
    const snap = makeSnapshot();
    snap.quotaStale = true;
    snap.quotaPools[0].staleAgeSeconds = 180;
    snap.quotaPools[0].burnRatePctPerHour = 30;
    snap.quotaPools[0].exhaustsInSeconds = 2400;
    snap.contextInsights = {
      latestContextTokens: 240_000,
      windowLimitTokens: 1_000_000,
      longContextCliffTokens: 200_000,
      compactionThresholdTokens: 512_000,
      inLongContextTier: true,
      cacheTtl: {
        modelId: 'gemini-4-neon-high',
        modelLabel: 'Gemini 4 Neon (High)',
        ttlSeconds: 180,
        elapsedSeconds: 45,
        remainingSeconds: 135,
        state: 'hot',
      },
      buckets: [
        { id: 'system_schemas', label: 'System, Rules & Tools', tokens: 30_000, pct: 12.5 },
        { id: 'tool_outputs', label: 'Tool & File Outputs', tokens: 120_000, pct: 50.0 },
        { id: 'assistant_thinking', label: 'Assistant & Thinking', tokens: 50_000, pct: 20.8 },
        { id: 'subagent_msgs', label: 'Subagents & Swarm', tokens: 10_000, pct: 4.2 },
        { id: 'user_prompts', label: 'User Prompts', tokens: 30_000, pct: 12.5 },
      ],
      compaction: {
        recommended: true,
        reason: 'In >200k tier (2x rate) · break-even 3 turns',
        breakEvenTurns: 3,
        estimatedRebuildCostUsd: 0.1,
        projectedSavedPerTurnUsd: 0.04,
      },
    };

    const html = renderOverview(snap);
    assert.ok(html.includes('Stale'));
    assert.ok(html.includes('Depletes ~40m'));
    assert.ok(html.includes('Tool &amp; File Outputs'));
    assert.ok(html.includes('Cache Hot'));
    assert.ok(html.includes('break-even 3 turns'));
    assert.ok(html.includes('200k'));
    assert.ok(html.includes('Auto-Compact'));
  });

  it('keeps every TypeScript source module under src/ strictly below 300 lines', () => {
    const srcRoot = join(process.cwd(), 'src');
    const stack = [srcRoot];
    while (stack.length > 0) {
      const dir = stack.pop()!;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.name.endsWith('.ts')) {
          const lines = readFileSync(full, 'utf8').split('\n').length;
          assert.ok(lines < 300, `${full} has ${lines} lines (must be < 300)`);
        }
      }
    }
  });
});

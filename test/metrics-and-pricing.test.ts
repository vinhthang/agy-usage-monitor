import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PRICING_EFFECTIVE_DATE,
  resolveModelIdentity,
  findModelPricing,
  estimateStepCostUsd,
  buildDynamicModelMap,
  loadPricingOverrides,
} from '../src/core/pricing.ts';
import {
  classifyColdCacheFlag,
  extractTrajectoryStepMetrics,
  getModelCacheTtlSeconds,
  summarizeSessionSteps,
} from '../src/core/step-metrics.ts';
import { buildAnalyticsSummary, exportSessionMarkdown } from '../src/core/analytics.ts';
import type { DashboardSnapshot, SessionSummaryRecord } from '../src/core/types.ts';

describe('pricing & model identity', () => {
  it('resolves placeholder aliases via live clientModelConfigs map first', () => {
    const dynMap = buildDynamicModelMap([
      {
        label: 'Gemini 4 Neon (High)',
        modelId: 'gemini-4-neon-high',
        modelOrAlias: { model: 'MODEL_PLACEHOLDER_M532' },
      },
      {
        label: 'Claude Opus 5.5 (High)',
        modelId: 'claude-opus-5-5-high',
        modelOrAlias: { model: 'MODEL_PLACEHOLDER_M402' },
      },
    ]);

    const neon = resolveModelIdentity('MODEL_PLACEHOLDER_M532', dynMap);
    assert.equal(neon.modelId, 'gemini-4-neon-high');
    assert.equal(neon.label, 'Gemini 4 Neon (High)');
    assert.equal(neon.family, 'gemini');

    const opus = resolveModelIdentity('MODEL_PLACEHOLDER_M402', dynMap);
    assert.equal(opus.modelId, 'claude-opus-5-5-high');
    assert.equal(opus.family, 'claude');

    const hydrogenTiered = resolveModelIdentity('gemini-4-hydrogen-tiered-high');
    assert.equal(hydrogenTiered.label, 'Gemini 4 Hydrogen (High)');
    assert.equal(hydrogenTiered.family, 'gemini');

    const flash38 = resolveModelIdentity('gemini-3.8-flash-high');
    assert.equal(flash38.label, 'Gemini 3.8 Flash (High)');
    assert.equal(flash38.family, 'gemini');

    assert.ok(estimateStepCostUsd('gemini-flash-worker-agy', 10_000, 90_000, 1_000) !== null);
  });

  it('returns null cost for unknown models rather than faking $0.00', () => {
    const cost = estimateStepCostUsd('completely-unknown-model-x', 1000, 5000, 500);
    assert.equal(cost, null);
  });

  it('computes accurate USD breakdown and cache savings for 2026-12-01 rates and supports JSON overrides', () => {
    assert.equal(PRICING_EFFECTIVE_DATE, '2026-12-01');
    const carbon = findModelPricing('gemini-4-carbon-high');
    assert.deepEqual({ input: carbon?.input, output: carbon?.output }, { input: 4.0, output: 20.0 });
    const neon = findModelPricing('gemini-4-neon-high');
    assert.deepEqual({ input: neon?.input, output: neon?.output }, { input: 3.0, output: 15.0 });
    const hydro = findModelPricing('gemini-4-hydrogen-high');
    assert.deepEqual({ input: hydro?.input, output: hydro?.output }, { input: 1.5, output: 7.5 });

    const cost = estimateStepCostUsd('gemini-4-neon-high', 100_000, 900_000, 10_000);
    assert.ok(cost !== null);
    assert.ok(cost.totalUsd > 0);
    assert.ok(cost.cacheSavedUsd > 0);
    assert.equal(
      Number((cost.inputUsd + cost.cacheReadUsd + cost.outputUsd).toFixed(8)),
      Number(cost.totalUsd.toFixed(8))
    );

    const dir = mkdtempSync(join(tmpdir(), 'agy-pricing-'));
    const prevEnv = process.env.AGY_USAGE_MONITOR_PRICING_FILE;
    try {
      const cfgPath = join(dir, 'pricing.json');
      writeFileSync(
        cfgPath,
        JSON.stringify({
          'gemini-4-carbon': { input: 9.0, cacheRead: 0.9, output: 45.0, family: 'gemini', label: 'Carbon Custom' },
        }),
        'utf8'
      );
      process.env.AGY_USAGE_MONITOR_PRICING_FILE = cfgPath;
      const loaded = loadPricingOverrides(cfgPath);
      assert.equal(loaded['gemini-4-carbon']?.input, 9.0);
      const overridden = findModelPricing('gemini-4-carbon-high');
      assert.equal(overridden?.input, 9.0);
      assert.equal(overridden?.output, 45.0);
    } finally {
      if (prevEnv === undefined) delete process.env.AGY_USAGE_MONITOR_PRICING_FILE;
      else process.env.AGY_USAGE_MONITOR_PRICING_FILE = prevEnv;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('applies above200k tiered rates when total context exceeds 200k tokens and parses custom above200k overrides', () => {
    const baseCost = estimateStepCostUsd('gemini-4-neon-high', 50_000, 100_000, 10_000);
    assert.ok(baseCost !== null);
    // 50k * $3 + 100k * $0.3 + 10k * $15 = 0.15 + 0.03 + 0.15 = 0.33
    assert.equal(Number(baseCost.totalUsd.toFixed(6)), 0.33);

    const longCost = estimateStepCostUsd('gemini-4-neon-high', 50_000, 200_000, 10_000);
    assert.ok(longCost !== null);
    // 250k > 200k => above200k (6.0 / 0.6 / 30.0): 50k*$6 + 200k*$0.6 + 10k*$30 = 0.30 + 0.12 + 0.30 = 0.72
    assert.equal(Number(longCost.totalUsd.toFixed(6)), 0.72);
    assert.equal(Number(longCost.cacheSavedUsd.toFixed(6)), 1.08);

    const dir = mkdtempSync(join(tmpdir(), 'agy-pricing-200k-'));
    try {
      const cfgPath = join(dir, 'pricing.json');
      writeFileSync(
        cfgPath,
        JSON.stringify({
          'gemini-4-carbon': {
            input: 4.0,
            cacheRead: 0.4,
            output: 20.0,
            family: 'gemini',
            label: 'Carbon',
            above200k: { input: 10.0, cacheRead: 1.0, output: 50.0 },
          },
        }),
        'utf8'
      );
      const loaded = loadPricingOverrides(cfgPath);
      assert.deepEqual(loaded['gemini-4-carbon']?.above200k, { input: 10.0, cacheRead: 1.0, output: 50.0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('trajectory step metrics & anomaly detection', () => {
  it('computes context tokens, cache hit %, TTFT, TPS, and flags anomalies', () => {
    const dynMap = buildDynamicModelMap([
      {
        label: 'Gemini 4 Neon (High)',
        modelId: 'gemini-4-neon-high',
        modelOrAlias: { model: 'MODEL_PLACEHOLDER_M532' },
      },
    ]);

    const steps = [
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: {
          createdAt: '2026-12-01T02:29:45.000Z',
          viewableAt: '2026-12-01T02:29:47.000Z', // 2000ms TTFT
          finishedGeneratingAt: '2026-12-01T02:29:51.000Z', // 4000ms generation
          generatorModel: 'MODEL_PLACEHOLDER_M532',
          modelUsage: {
            model: 'MODEL_PLACEHOLDER_M532',
            inputTokens: '20000',
            cacheReadTokens: '80000',
            outputTokens: '400',
            thinkingOutputTokens: '150',
            responseOutputTokens: '250',
          },
        },
        plannerResponse: {
          toolCalls: [{ name: 'read_file' }, { name: 'run_command' }],
        },
      },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: {
          createdAt: '2026-12-01T02:30:00.000Z',
          viewableAt: '2026-12-01T02:30:14.000Z', // 14000ms slow TTFT
          finishedGeneratingAt: '2026-12-01T02:30:16.000Z',
          generatorModel: 'MODEL_PLACEHOLDER_M532',
          modelUsage: {
            model: 'MODEL_PLACEHOLDER_M532',
            inputTokens: '190000',
            cacheReadTokens: '10000', // 5% low_cache + 200k spike
            outputTokens: '200',
            thinkingOutputTokens: '100',
            responseOutputTokens: '100',
          },
        },
        plannerResponse: { toolCalls: [] },
      },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: {
          createdAt: '2026-12-01T02:31:00.000Z',
          viewableAt: '2026-12-01T02:31:01.000Z',
          finishedGeneratingAt: '2026-12-01T02:31:03.000Z',
          generatorModel: 'MODEL_PLACEHOLDER_M532',
          modelUsage: {
            model: 'MODEL_PLACEHOLDER_M532',
            inputTokens: '40000',
            cacheReadTokens: '10000', // dropped >45% from 200k -> compaction
            outputTokens: '100',
            thinkingOutputTokens: '20',
            responseOutputTokens: '80',
          },
        },
        plannerResponse: { toolCalls: [] },
      },
    ];

    const rows = extractTrajectoryStepMetrics(
      steps,
      { id: 'main', name: 'Main Agent', role: 'coordinator', isMain: true },
      dynMap
    );

    assert.equal(rows.length, 3);
    assert.equal(rows[0].contextTokens, 100_000);
    assert.equal(rows[0].cacheHitPct, 80);
    assert.equal(rows[0].ttftMs, 2000);
    assert.equal(rows[0].genDurationMs, 4000);
    assert.equal(rows[0].tps, 100);
    assert.deepEqual(rows[0].toolNames, ['read_file', 'run_command']);
    assert.equal(rows[0].anomalies.length, 0);

    assert.ok(rows[1].anomalies.includes('slow_ttft'));
    assert.ok(rows[1].anomalies.includes('low_cache'));
    assert.ok(rows[1].anomalies.includes('context_spike'));

    assert.ok(rows[2].anomalies.includes('compaction'));

    const summary = summarizeSessionSteps(rows);
    assert.equal(summary.totalUncachedInputTokens, 250_000);
    assert.equal(summary.totalCacheReadTokens, 100_000);
    assert.equal(summary.totalOutputTokens, 700);
    assert.equal(summary.latestContextTokens, 50_000);
    assert.ok(summary.avgTps !== null);
    assert.ok(summary.avgTtftMs !== null);
    const expectedCacheSaved = rows.reduce((acc, r) => acc + (r.cost?.cacheSavedUsd ?? 0), 0);
    assert.equal(summary.totalCacheSavedUsd, expectedCacheSaved);
  });

  it('aggregates exact cacheSavingsUsd and exports countdown window in markdown', () => {
    const nowMs = 1_700_000_000_000;
    const session: SessionSummaryRecord = {
      conversationId: 'c1',
      title: 'Cache Test',
      status: 'IDLE',
      workspace: 'repo',
      stepCount: 2,
      lastModifiedMs: nowMs - 1000,
      lastUserInputMs: nowMs - 1000,
      subagentCount: 0,
      childIds: [],
      agentName: '',
      parentConversationId: '',
      nestingDepth: 0,
      totalUncachedInputTokens: 1000,
      totalCacheReadTokens: 900_000,
      totalOutputTokens: 100,
      totalThinkingTokens: 0,
      totalCostUsd: 0.2,
      totalCacheSavedUsd: 1.62,
      avgTps: 100,
      avgTtftMs: 500,
      latestContextTokens: 901_000,
      latestCacheHitPct: 99.8,
      primaryModelId: 'gemini-4-neon-high',
      primaryModelLabel: 'Gemini 4 Neon (High)',
    };
    const allById = new Map([[session.conversationId, session]]);
    const analytics = buildAnalyticsSummary([session], allById, '7d', nowMs);
    assert.equal(analytics.cacheSavingsUsd, 1.62);

    const snap: DashboardSnapshot = {
      generatedAtMs: nowMs,
      lsConnected: true,
      lsError: null,
      sqliteConnected: true,
      selectedConversationId: 'c1',
      activeSession: session,
      agents: [],
      steps: [],
      totalStepsCount: 0,
      sessions: [session],
      quotaPools: [
        {
          poolId: 'gemini-4',
          label: 'Gemini 4',
          remainingPct: 50.1,
          resetTimeIso: null,
          resetInSeconds: 1800,
          windowDurationSec: 18000,
          expectedRemainingPct: 10,
          paceDeltaPct: 82.2,
          fiveHour: {
            bucketId: 'gemini-5h',
            window: '5h',
            label: '5-Hour',
            remainingPct: 92,
            disabled: false,
            description: '',
            resetTimeIso: null,
            resetInSeconds: 1800,
            windowDurationSec: 18000,
            expectedRemainingPct: 10,
            paceDeltaPct: 82,
          },
          weekly: null,
          buckets: [],
          models: [],
        },
      ],
      planCredits: null,
      analytics,
      safety: {
        sourcesScanned: 0,
        toolSafetyChecks: 0,
        toolSafetyTriggered: 0,
        flashLiteRuns: 0,
        flashLiteSkipped: 0,
        heavyRiskRuns: 0,
        heavyRiskTriggered: 0,
        rateLimit429Count: 0,
        recentEvents: [],
        logPaths: [],
      },
    };
    const md = exportSessionMarkdown(snap);
    assert.ok(md.includes('30m 92%'));
    assert.ok(md.includes('$1.62'));
  });

  it('attributes 3-way cold-cache causes (TTL expired, model switch, post-compact rebuild)', () => {
    assert.equal(getModelCacheTtlSeconds('gemini-4-carbon-high'), 90);
    assert.equal(getModelCacheTtlSeconds('claude-opus-5-5-high'), 120);
    assert.equal(getModelCacheTtlSeconds('gemini-4-neon-high'), 180);
    assert.equal(getModelCacheTtlSeconds('gpt-5'), 300);

    assert.equal(
      classifyColdCacheFlag({
        prevFinishedAtMs: 1_000_000,
        currCreatedAtMs: 1_100_000, // 100s > 90s Carbon TTL
        prevModelId: 'gemini-4-carbon-high',
        currModelId: 'gemini-4-carbon-high',
        prevCompacted: false,
      }),
      'cache_ttl_expired'
    );

    const steps = [
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'DONE',
        metadata: {
          createdAt: '2026-12-01T02:00:00.000Z',
          viewableAt: '2026-12-01T02:00:01.000Z',
          finishedGeneratingAt: '2026-12-01T02:00:03.000Z',
          modelUsage: { model: 'gemini-4-carbon-high', inputTokens: '10000', cacheReadTokens: '80000', outputTokens: '200' },
        },
        plannerResponse: { toolCalls: [{ name: 'read_file' }] },
      },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'DONE',
        metadata: {
          createdAt: '2026-12-01T02:02:00.000Z', // 117s > 90s Carbon TTL
          viewableAt: '2026-12-01T02:02:01.000Z',
          finishedGeneratingAt: '2026-12-01T02:02:02.000Z',
          modelUsage: { model: 'gemini-4-carbon-high', inputTokens: '90000', cacheReadTokens: '5000', outputTokens: '100' },
        },
        plannerResponse: { toolCalls: [] },
      },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'DONE',
        metadata: {
          createdAt: '2026-12-01T02:02:10.000Z',
          viewableAt: '2026-12-01T02:02:11.000Z',
          finishedGeneratingAt: '2026-12-01T02:02:12.000Z',
          modelUsage: { model: 'gemini-4-hydrogen-high', inputTokens: '95000', cacheReadTokens: '2000', outputTokens: '100' },
        },
        plannerResponse: { toolCalls: [{ name: 'edit_file' }] },
      },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'DONE',
        metadata: {
          createdAt: '2026-12-01T02:02:20.000Z',
          viewableAt: '2026-12-01T02:02:21.000Z',
          finishedGeneratingAt: '2026-12-01T02:02:22.000Z',
          modelUsage: { model: 'gemini-4-hydrogen-high', inputTokens: '30000', cacheReadTokens: '1000', outputTokens: '100' },
        },
        plannerResponse: { toolCalls: [] },
      },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'DONE',
        metadata: {
          createdAt: '2026-12-01T02:02:30.000Z',
          viewableAt: '2026-12-01T02:02:31.000Z',
          finishedGeneratingAt: '2026-12-01T02:02:32.000Z',
          modelUsage: { model: 'gemini-4-hydrogen-high', inputTokens: '35000', cacheReadTokens: '2000', outputTokens: '100' },
        },
        plannerResponse: { toolCalls: [] },
      },
    ];

    const rows = extractTrajectoryStepMetrics(steps, {
      id: 'main',
      name: 'Main Agent',
      role: 'coordinator',
      isMain: true,
    });
    assert.ok(rows[1].anomalies.includes('low_cache'));
    assert.ok(rows[1].anomalies.includes('cache_ttl_expired'));
    assert.ok(rows[2].anomalies.includes('low_cache'));
    assert.ok(rows[2].anomalies.includes('model_switch_miss'));
    assert.ok(rows[3].anomalies.includes('compaction'));
    assert.ok(rows[4].anomalies.includes('low_cache'));
    assert.ok(rows[4].anomalies.includes('post_compact_rebuild'));

    const summary = summarizeSessionSteps(rows);
    assert.equal(summary.firstEditContextTokens, 97_000);
    assert.ok(summary.byModel?.['gemini-4-carbon-high']);
    assert.ok(summary.byModel?.['gemini-4-hydrogen-high']);
    assert.equal(summary.byModel?.['gemini-4-carbon-high'].steps, 2);
    assert.equal(summary.byModel?.['gemini-4-hydrogen-high'].steps, 3);
  });

  it('rolls up multi-model byModel and multi-day byDate slices accurately in analytics', () => {
    const nowMs = Date.parse('2026-12-01T12:00:00Z');
    const session: SessionSummaryRecord = {
      conversationId: 'multi-1',
      title: 'Plan + Execute',
      status: 'IDLE',
      workspace: 'repo',
      stepCount: 7,
      lastModifiedMs: nowMs,
      lastUserInputMs: nowMs,
      subagentCount: 0,
      childIds: [],
      agentName: '',
      parentConversationId: '',
      nestingDepth: 0,
      totalUncachedInputTokens: 21_000,
      totalCacheReadTokens: 81_000,
      totalOutputTokens: 2_100,
      totalThinkingTokens: 500,
      totalCostUsd: 0.95,
      totalCacheSavedUsd: 0.5,
      avgTps: 80,
      avgTtftMs: 700,
      latestContextTokens: 30_000,
      latestCacheHitPct: 80,
      primaryModelId: 'gemini-4-hydrogen-high',
      primaryModelLabel: 'Gemini 4 Hydrogen (High)',
      byModel: {
        'gemini-4-carbon-high': {
          modelId: 'gemini-4-carbon-high',
          label: 'Gemini 4 Carbon (High)',
          uncachedInputTokens: 15_000,
          cacheReadTokens: 40_000,
          outputTokens: 1_500,
          costUsd: 0.8,
          steps: 2,
        },
        'gemini-4-hydrogen-high': {
          modelId: 'gemini-4-hydrogen-high',
          label: 'Gemini 4 Hydrogen (High)',
          uncachedInputTokens: 5_000,
          cacheReadTokens: 40_000,
          outputTokens: 500,
          costUsd: 0.1,
          steps: 5,
        },
      },
      byDate: {
        '2026-11-20': {
          dateKey: '2026-11-20',
          uncachedInputTokens: 1_000,
          cacheReadTokens: 1_000,
          outputTokens: 100,
          costUsd: 0.05,
        },
        '2026-11-30': {
          dateKey: '2026-11-30',
          uncachedInputTokens: 15_000,
          cacheReadTokens: 40_000,
          outputTokens: 1_500,
          costUsd: 0.8,
        },
        '2026-12-01': {
          dateKey: '2026-12-01',
          uncachedInputTokens: 5_000,
          cacheReadTokens: 40_000,
          outputTokens: 500,
          costUsd: 0.1,
        },
      },
    };
    const analytics = buildAnalyticsSummary([session], new Map([[session.conversationId, session]]), '7d', nowMs);
    const carbonRow = analytics.topModels.find((m) => m.key === 'gemini-4-carbon-high');
    const hydroRow = analytics.topModels.find((m) => m.key === 'gemini-4-hydrogen-high');
    assert.ok(carbonRow && hydroRow);
    assert.equal(analytics.totalTokens, 102_000);
    assert.equal(Number(analytics.totalCostUsd.toFixed(2)), 0.9);
    assert.equal(analytics.topWorkspaces[0]?.tokens, 102_000);
    assert.equal(analytics.topSessions[0]?.tokens, 102_000);
    assert.equal(Number(carbonRow.costUsd.toFixed(2)), 0.78); // scaled proportionally or exact in-range
    assert.deepEqual(
      analytics.dailySeries.map((d) => d.dateKey),
      ['2026-11-30', '2026-12-01']
    );

    const daily1d = buildAnalyticsSummary([session], new Map([[session.conversationId, session]]), '1d', nowMs);
    assert.equal(daily1d.dailySeries.some((d) => d.dateKey === '2026-11-20'), false);
    assert.equal(daily1d.dailySeries.some((d) => d.dateKey === '2026-12-01'), true);
  });
});

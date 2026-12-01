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
import { extractTrajectoryStepMetrics, summarizeSessionSteps } from '../src/core/step-metrics.ts';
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
});

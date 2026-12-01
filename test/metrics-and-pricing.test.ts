import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveModelIdentity,
  estimateStepCostUsd,
  buildDynamicModelMap,
} from '../src/core/pricing.ts';
import { extractTrajectoryStepMetrics, summarizeSessionSteps } from '../src/core/step-metrics.ts';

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
  });

  it('returns null cost for unknown models rather than faking $0.00', () => {
    const cost = estimateStepCostUsd('completely-unknown-model-x', 1000, 5000, 500);
    assert.equal(cost, null);
  });

  it('computes accurate USD breakdown and cache savings for known models', () => {
    const cost = estimateStepCostUsd('gemini-4-neon-high', 100_000, 900_000, 10_000);
    assert.ok(cost !== null);
    assert.ok(cost.totalUsd > 0);
    assert.ok(cost.cacheSavedUsd > 0);
    assert.equal(
      Number((cost.inputUsd + cost.cacheReadUsd + cost.outputUsd).toFixed(8)),
      Number(cost.totalUsd.toFixed(8))
    );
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
  });
});

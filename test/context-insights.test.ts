import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { UsageAggregator } from '../src/core/aggregator.ts';
import { LsClient } from '../src/core/ls-client.ts';
import {
  buildContextInsights,
  computeCacheTtlStatus,
  exportHandoffMarkdown,
} from '../src/core/context-insights.ts';
import type { SessionSummaryRecord, StepMetricsRow } from '../src/core/types.ts';

function makeStep(overrides: Partial<StepMetricsRow> = {}): StepMetricsRow {
  return {
    stepKey: 'main:1',
    stepIndex: 1,
    agentId: 'main',
    agentName: 'Main Agent',
    isMainAgent: true,
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    createdAtMs: 1_000_000,
    finishedAtMs: 1_005_000,
    modelId: 'gemini-4-neon-high',
    modelLabel: 'Gemini 4 Neon (High)',
    uncachedInputTokens: 5_000,
    cacheReadTokens: 65_000,
    contextTokens: 70_000,
    outputTokens: 500,
    thinkingTokens: 200,
    responseTokens: 300,
    cacheHitPct: 92.8,
    ttftMs: 800,
    genDurationMs: 2000,
    tps: 150,
    cost: { totalUsd: 0.04, inputUsd: 0.015, cacheReadUsd: 0.0195, outputUsd: 0.0075, cacheSavedUsd: 0.1755 },
    toolNames: ['read_file'],
    anomalies: [],
    ...overrides,
  };
}

describe('context-insights: cache TTL, X-Ray buckets, /compact break-even, and handoff', () => {
  it('computes hot, cooling, and expired Cache TTL states per model family', () => {
    const carbon = makeStep({ modelId: 'gemini-4-carbon-high', modelLabel: 'Gemini 4 Carbon (High)', finishedAtMs: 1_000_000 });
    const hot = computeCacheTtlStatus(carbon, 1_030_000);
    assert.equal(hot?.ttlSeconds, 90);
    assert.equal(hot?.remainingSeconds, 60);
    assert.equal(hot?.state, 'hot');

    const cooling = computeCacheTtlStatus(carbon, 1_075_000);
    assert.equal(cooling?.remainingSeconds, 15);
    assert.equal(cooling?.state, 'cooling');

    const expired = computeCacheTtlStatus(carbon, 1_100_000);
    assert.equal(expired?.remainingSeconds, 0);
    assert.equal(expired?.state, 'expired');

    const neon = makeStep({ modelId: 'gemini-4-neon-high', finishedAtMs: 1_000_000 });
    assert.equal(computeCacheTtlStatus(neon, 1_060_000)?.remainingSeconds, 120);
  });

  it('builds 5 X-Ray buckets summing to latestContextTokens and evaluates /compact break-even', () => {
    const hotStep = makeStep({ uncachedInputTokens: 3_500, cacheReadTokens: 66_500, contextTokens: 70_000, cacheHitPct: 95 });
    const hotInsights = buildContextInsights({
      steps: [hotStep],
      hints: {
        recentUserRequests: ['Check pricing'],
        touchedFiles: ['src/core/pricing.ts'],
        charBuckets: { systemAndSchemas: 8000, toolOutputs: 40000, assistantAndThinking: 12000, subagentMsgs: 2000, userPrompts: 6000 },
      },
      nowMs: 1_020_000,
    });
    assert.ok(hotInsights);
    assert.equal(hotInsights.buckets.length, 5);
    assert.equal(
      hotInsights.buckets.reduce((s, b) => s + b.tokens, 0),
      70_000
    );
    assert.equal(hotInsights.longContextCliffTokens, 200_000);
    assert.equal(hotInsights.compactionThresholdTokens, 512_000);
    assert.equal(hotInsights.inLongContextTier, false);
    assert.equal(hotInsights.compaction.recommended, false);

    const bloatedStep = makeStep({
      uncachedInputTokens: 200_000,
      cacheReadTokens: 260_000,
      contextTokens: 460_000,
      cacheHitPct: 56.5,
      finishedAtMs: 1_000_000,
    });
    const bloatedInsights = buildContextInsights({ steps: [bloatedStep], nowMs: 1_300_000 });
    assert.ok(bloatedInsights);
    assert.equal(bloatedInsights.inLongContextTier, true);
    assert.equal(bloatedInsights.compaction.recommended, true);
    assert.ok((bloatedInsights.compaction.breakEvenTurns ?? 99) <= 5);
  });

  it('exports concise zero-LLM handoff markdown with user goals and touched files', () => {
    const session: SessionSummaryRecord = {
      conversationId: 'c-handoff',
      title: 'Telemetry Upgrade',
      status: 'IDLE',
      workspace: 'agy-usage-monitor',
      stepCount: 4,
      lastModifiedMs: 1_005_000,
      lastUserInputMs: 1_000_000,
      subagentCount: 1,
      childIds: ['sub-1'],
      agentName: '',
      parentConversationId: '',
      nestingDepth: 0,
      totalUncachedInputTokens: 10_000,
      totalCacheReadTokens: 80_000,
      totalOutputTokens: 1_000,
      totalThinkingTokens: 300,
      totalCostUsd: 0.12,
      totalCacheSavedUsd: 0.25,
      avgTps: 90,
      avgTtftMs: 700,
      latestContextTokens: 70_000,
      latestCacheHitPct: 92,
      primaryModelId: 'gemini-4-neon-high',
      primaryModelLabel: 'Gemini 4 Neon (High)',
    };
    const md = exportHandoffMarkdown({
      session,
      steps: [makeStep()],
      hints: {
        recentUserRequests: ['Apply all 7 telemetry recommendations'],
        touchedFiles: ['src/core/pricing.ts', 'src/core/step-metrics.ts'],
        charBuckets: { systemAndSchemas: 0, toolOutputs: 1000, assistantAndThinking: 500, subagentMsgs: 0, userPrompts: 200 },
      },
      activeSubagents: ['research (running)'],
      nowMs: 1_020_000,
    });
    assert.ok(md.includes('Telemetry Upgrade'));
    assert.ok(md.includes('agy-usage-monitor'));
    assert.ok(md.includes('Apply all 7 telemetry recommendations'));
    assert.ok(md.includes('src/core/pricing.ts'));
    assert.ok(md.includes('research (running)'));
  });

  it('scopes transcript hints and handoff markdown to the selected subagent when agentFilter is set', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-sub-handoff-'));
    try {
      const dbPath = join(dir, 'conversation_summaries.db');
      const brainDir = join(dir, 'brain');
      const dataDir = join(dir, 'data');
      const rootId = '11111111-1111-4111-8111-111111111111';
      const childId = '22222222-2222-4222-8222-222222222222';
      mkdirSync(join(brainDir, rootId, '.system_generated', 'logs'), { recursive: true });
      mkdirSync(join(brainDir, childId, '.system_generated', 'logs'), { recursive: true });

      writeFileSync(
        join(brainDir, rootId, '.system_generated', 'logs', 'transcript.jsonl'),
        [
          JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\nRoot goal\n</USER_REQUEST>' }),
          JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 1000, cache_read_tokens: 9000, output_tokens: 100, tool_calls: [{ name: 'read_file', args: { Path: '/root/main.ts' } }] }),
        ].join('\n'),
        'utf8'
      );
      writeFileSync(
        join(brainDir, childId, '.system_generated', 'logs', 'transcript.jsonl'),
        [
          JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\nAudit worker slice\n</USER_REQUEST>' }),
          JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-high', input_tokens: 2000, cache_read_tokens: 18000, output_tokens: 200, tool_calls: [{ name: 'read_file', args: { Path: '/sub/worker.ts' } }] }),
        ].join('\n'),
        'utf8'
      );

      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT PRIMARY KEY,
          title TEXT NOT NULL DEFAULT "",
          step_count INTEGER NOT NULL DEFAULT 0,
          last_modified_time DATETIME NOT NULL,
          workspace_uris TEXT NOT NULL DEFAULT "",
          status TEXT NOT NULL DEFAULT "",
          agent_name TEXT NOT NULL DEFAULT "",
          parent_conversation_id TEXT NOT NULL DEFAULT "",
          nesting_depth INTEGER NOT NULL DEFAULT 0,
          last_user_input_time DATETIME NOT NULL DEFAULT ""
        );
        CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL);
      `);
      db.prepare(`INSERT INTO conversation_summaries (conversation_id, title, step_count, last_modified_time) VALUES (?, ?, ?, ?)`).run(rootId, 'Root', 2, '2026-12-01 02:00:00+00:00');
      db.prepare(`INSERT INTO conversation_summaries (conversation_id, title, step_count, last_modified_time, agent_name) VALUES (?, ?, ?, ?, ?)`).run(childId, 'Worker', 2, '2026-12-01 02:01:00+00:00', 'worker');
      db.prepare(`INSERT INTO conversation_parents (conversation_id, parent_id) VALUES (?, ?)`).run(childId, rootId);
      db.close();

      const fakeLs = new LsClient();
      fakeLs.getUserStatus = async () => { throw new Error('offline'); };
      fakeLs.retrieveUserQuotaSummary = async () => { throw new Error('offline'); };

      const { SqliteTrajectoryLedger } = await import('../src/core/sqlite-ledger.ts');
      const agg = new UsageAggregator({
        lsClient: fakeLs,
        ledger: new SqliteTrajectoryLedger({ dbPath, brainDir, dataDir }),
        brainDir,
        dataDir,
      });

      const handoff = await agg.exportHandoff({ conversationId: rootId, agentFilter: childId });
      assert.ok(handoff.includes('/sub/worker.ts'));
      assert.ok(handoff.includes('Audit worker slice'));
      assert.equal(handoff.includes('/root/main.ts'), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

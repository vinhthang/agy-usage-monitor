import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpStdioServer } from '../src/server/mcp-stdio.ts';
import { createQuotaPoolPoller, SIDEBAR_POLL_INTERVAL_MS } from '../src/server/quota-poller.ts';

function sendJsonRpcLines(
  server: McpStdioServer,
  messages: Array<Record<string, unknown>>
): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve) => {
    const input = new PassThrough();
    const output = new PassThrough();
    const received: Array<Record<string, unknown>> = [];
    let buffer = '';

    output.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        received.push(JSON.parse(line) as Record<string, unknown>);
      }
      if (received.length >= messages.filter((m) => 'id' in m).length) {
        resolve(received);
      }
    });

    server.attach(input, output);
    for (const msg of messages) {
      input.write(`${JSON.stringify(msg)}\n`);
    }
    input.end();
  });
}

describe('MCP stdio server & SEP-1865 app metadata', () => {
  it('exposes open_usage_monitor with aux_pane + global entrypoints and app-only polling tools', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-mcp-'));
    try {
      const htmlPath = join(dir, 'app.html');
      writeFileSync(htmlPath, '<!doctype html><html><body>OK</body></html>', 'utf8');

      const fakeSnapshot = {
        generatedAtMs: 1700000000000,
        lsConnected: true,
        lsError: null,
        sqliteConnected: true,
        selectedConversationId: 'conv-1',
        activeSession: {
          conversationId: 'conv-1',
          title: 'Demo Session',
          status: 'IDLE',
          workspace: 'demo',
          stepCount: 3,
          lastModifiedMs: 1700000000000,
          lastUserInputMs: 1700000000000,
          subagentCount: 0,
          childIds: [],
          agentName: '',
          parentConversationId: '',
          nestingDepth: 0,
          totalUncachedInputTokens: 1000,
          totalCacheReadTokens: 4000,
          totalOutputTokens: 250,
          totalThinkingTokens: 50,
          totalCostUsd: 0.01,
          totalCacheSavedUsd: 0.005,
          avgTps: 90,
          avgTtftMs: 1200,
          latestContextTokens: 5000,
          latestCacheHitPct: 80,
          primaryModelId: 'gemini-4-neon-high',
          primaryModelLabel: 'Gemini 4 Neon (High)',
        },
        agents: [],
        steps: [],
        totalStepsCount: 0,
        sessions: [],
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
              window: '5h' as const,
              label: '5-Hour',
              remainingPct: 92.2,
              disabled: false,
              description: '',
              resetTimeIso: '2026-12-01T04:01:40Z',
              resetInSeconds: 1800,
              windowDurationSec: 18000,
              expectedRemainingPct: 10,
              paceDeltaPct: 82.2,
            },
            weekly: {
              bucketId: 'gemini-weekly',
              window: 'weekly' as const,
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
            buckets: [],
            models: ['Gemini 4 Neon'],
          },
        ],
        planCredits: null,
        analytics: {
          range: '7d' as const,
          totalTokens: 5250,
          totalUncachedInputTokens: 1000,
          totalCacheReadTokens: 4000,
          totalOutputTokens: 250,
          totalCostUsd: 0.01,
          cacheSavingsUsd: 0.005,
          overallCacheHitPct: 80,
          sessionCount: 1,
          dailySeries: [],
          heatmapDays: [],
          topModels: [],
          topWorkspaces: [],
          topSessions: [],
        },
        safety: {
          sourcesScanned: 1,
          toolSafetyChecks: 2,
          toolSafetyTriggered: 0,
          flashLiteRuns: 1,
          flashLiteSkipped: 0,
          heavyRiskRuns: 0,
          heavyRiskTriggered: 0,
          rateLimit429Count: 0,
          recentEvents: [],
          logPaths: [],
        },
      };

      let currentPools = fakeSnapshot.quotaPools;
      const server = new McpStdioServer({
        appHtmlPath: htmlPath,
        getQuotaPools: async () => currentPools,
        getSnapshot: async () => ({ ...fakeSnapshot, quotaPools: currentPools }),
        exportMarkdown: async () => '# Report',
        exportHandoff: async () => '# Handoff Brief',
      });

      const replies = await sendJsonRpcLines(server, [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
        { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        { jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} },
        { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'ui://agy-usage-monitor/app.html' } },
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'open_usage_monitor', arguments: {} } },
        { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'app_get_snapshot', arguments: { range: '7d' } } },
        { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'app_export_handoff', arguments: {} } },
      ]);

      assert.equal(replies.length, 7);
      const byId = (reqId: number) => replies.find((r) => r.id === reqId);

      const initRes = byId(1)?.result as { capabilities: { tools: { listChanged: boolean } } };
      assert.equal(initRes.capabilities.tools.listChanged, true);

      const toolsRes = byId(2)?.result as {
        tools: Array<{ name: string; title?: string; _meta?: Record<string, unknown> }>;
      };
      const openTool = toolsRes.tools.find((t) => t.name === 'open_usage_monitor');
      const pollTool = toolsRes.tools.find((t) => t.name === 'app_get_snapshot');
      const handoffTool = toolsRes.tools.find((t) => t.name === 'app_export_handoff');
      assert.ok(openTool);
      assert.ok(pollTool);
      assert.ok(handoffTool);
      assert.deepEqual((handoffTool._meta?.ui as { visibility: string[] }).visibility, ['app']);
      const modelTools = toolsRes.tools.filter((t) =>
        ((t._meta?.ui as { visibility?: string[] })?.visibility || []).includes('model')
      );
      assert.deepEqual(
        modelTools.map((t) => t.name),
        ['open_usage_monitor']
      );

      const handoffRes = byId(8)?.result as { structuredContent: { markdown: string } };
      assert.equal(handoffRes.structuredContent.markdown, '# Handoff Brief');
      assert.equal(openTool.title, 'Usage Monitor · 30m 92% · 2d 2h 50%');
      const entrypoints = (openTool._meta?.['com.google.antigravity/ui'] as { entrypoints: Array<{ title: string }> }).entrypoints;
      assert.equal(entrypoints[0].title, 'Usage Monitor · 30m 92% · 2d 2h 50%');
      assert.equal(entrypoints[1].title, 'Usage Monitor · 30m 92% · 2d 2h 50%');
      assert.equal((openTool._meta?.ui as { resourceUri: string }).resourceUri, 'ui://agy-usage-monitor/app.html');
      assert.deepEqual(
        (pollTool._meta?.ui as { visibility: string[] }).visibility,
        ['app']
      );

      // Rejects invalid non-UUID conversationId with -32602
      const badReplies = await sendJsonRpcLines(server, [
        { jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'open_usage_monitor', arguments: { conversationId: '../traversal' } } },
      ]);
      assert.equal((badReplies[0].error as { code: number }).code, -32602);

      // Verify notifications/tools/list_changed fires when quota percentages or weekly countdown change
      currentPools = [
        {
          ...fakeSnapshot.quotaPools[0],
          fiveHour: { ...fakeSnapshot.quotaPools[0].fiveHour!, remainingPct: 88.4 },
          weekly: { ...fakeSnapshot.quotaPools[0].weekly!, resetInSeconds: 266400 },
        },
      ];
      const input = new PassThrough();
      const output = new PassThrough();
      const emitted: Array<Record<string, unknown>> = [];
      let buf = '';
      await new Promise<void>((resolve) => {
        output.on('data', (c: Buffer) => {
          buf += c.toString('utf8');
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const l of lines) if (l.trim()) emitted.push(JSON.parse(l) as Record<string, unknown>);
          if (emitted.length >= 2) resolve();
        });
        server.attach(input, output);
        input.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'app_get_snapshot', arguments: {} } })}\n`
        );
        input.end();
      });
      assert.ok(emitted.some((m) => m.method === 'notifications/tools/list_changed'));

      const postChangeReplies = await sendJsonRpcLines(server, [
        { jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} },
      ]);
      const postTools = (postChangeReplies[0].result as { tools: Array<{ name: string; title?: string }> }).tools;
      assert.equal(postTools.find((t) => t.name === 'open_usage_monitor')?.title, 'Usage Monitor · 30m 88% · 3d 2h 50%');

      const resRead = byId(4)?.result as { contents: Array<{ mimeType: string; text: string }> };
      assert.equal(resRead.contents[0].mimeType, 'text/html;profile=mcp-app');
      assert.ok(resRead.contents[0].text.includes('<!doctype html>'));

      const callOpen = byId(5)?.result as { content: Array<{ text: string }>; structuredContent: { lsConnected: boolean } };
      assert.ok(callOpen.content[0].text.includes('Demo Session'));
      assert.equal(callOpen.structuredContent.lsConnected, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('polls sidebar quota every 3s, bypasses short cache on tick, and notifies title changes', async () => {
    assert.equal(SIDEBAR_POLL_INTERVAL_MS, 3_000);
    let nowMs = 1_700_000_000_000;
    let fetches = 0;
    let pct = 96;
    const makePool = (p: number) => [
      {
        poolId: 'gemini-4',
        label: 'Gemini 4',
        remainingPct: p,
        resetTimeIso: null,
        resetInSeconds: 1800,
        windowDurationSec: 18000,
        expectedRemainingPct: 10,
        paceDeltaPct: 86,
        fiveHour: {
          bucketId: 'gemini-5h',
          window: '5h' as const,
          label: '5-Hour',
          remainingPct: p,
          disabled: false,
          description: '',
          resetTimeIso: null,
          resetInSeconds: 1800,
          windowDurationSec: 18000,
          expectedRemainingPct: 10,
          paceDeltaPct: 86,
        },
        weekly: null,
        buckets: [],
        models: [],
      },
    ];
    const notifications: number[] = [];
    const poller = createQuotaPoolPoller({
      now: () => nowMs,
      fetchLivePools: async () => {
        fetches += 1;
        return makePool(pct);
      },
      onPools: (pools) => notifications.push(pools[0].remainingPct),
    });

    await poller.tick();
    assert.equal(fetches, 1);
    assert.deepEqual(notifications, [96]);

    // Within 2s TTL, getPools(false) reuses cached result without extra RPC
    nowMs += 500;
    const cached = await poller.getPools(false);
    assert.equal(fetches, 1);
    assert.equal(cached[0].remainingPct, 96);

    // Tick bypasses cache and picks up changed quota
    pct = 94;
    await poller.tick();
    assert.equal(fetches, 2);
    assert.deepEqual(notifications, [96, 94]);
  });
});

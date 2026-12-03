import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildAuditReport, formatAuditReportText } from '../src/cli/audit.ts';
import { formatCliStatusLine, getStatusLineConfigSnippet } from '../src/cli/statusline.ts';

describe('cli-statusline formatter & --print-config', () => {
  it('formats single-line ANSI statusline within terminal_width without throwing on partial payloads', () => {
    const line = formatCliStatusLine({
      agent_state: 'working',
      model: { id: 'gemini-4-neon-high', display_name: 'Gemini 4 Neon (High)' },
      context_window: { used_percentage: 42.3, total_input_tokens: 84600, context_window_size: 200000 },
      quota: {
        'gemini-5h': { remaining_fraction: 0.92, reset_in_seconds: 15300 },
        'gemini-weekly': { remaining_fraction: 0.5, reset_in_seconds: 180000 },
      },
      subagents: [
        { name: 'research', role: 'research', status: 'running' },
        { name: 'verify', role: 'verifier', status: 'completed' },
      ],
      cost: { total_usd: 0.1234 },
      terminal_width: 120,
    });

    const plain = line.replace(/\x1b\[[0-9;]*m/g, '');
    assert.ok(plain.includes('Gemini 4 Neon (High)'));
    assert.ok(plain.includes('42%'));
    assert.ok(plain.includes('4h 15m 92%'));
    assert.ok(plain.includes('2d 2h 50%'));
    assert.ok(plain.includes('$0.123'));
    assert.ok(plain.length <= 120);

    const empty = formatCliStatusLine({});
    assert.ok(empty.length > 0);
  });

  it('produces valid opt-in statusLine config snippet without mutating files', () => {
    const cfg = getStatusLineConfigSnippet('/path/to/dist/cli-statusline.mjs');
    assert.equal(cfg.statusLine.type, 'command');
    assert.equal(cfg.statusLine.enabled, true);
    assert.ok(cfg.statusLine.command.includes('/path/to/dist/cli-statusline.mjs'));
  });

  it('routes quota display to the active model family and supports compact/full presets + cache TTL', () => {
    const payload = {
      agent_state: 'working',
      model: { id: 'gemini-4-carbon-high', display_name: 'Gemini 4 Carbon (High)' },
      context_window: { used_percentage: 55 },
      cache_ttl_remaining_sec: 42,
      quota: {
        'claude-weekly': { remaining_fraction: 0.05, reset_in_seconds: 200000 },
        'gemini-5h': { remaining_fraction: 0.91, reset_in_seconds: 7200 },
        'gemini-weekly': { remaining_fraction: 0.64, reset_in_seconds: 300000 },
      },
      subagents: [{ name: 'research', status: 'running' }],
      cost: { total_usd: 0.25 },
      terminal_width: 140,
    };

    const balanced = formatCliStatusLine(payload, { preset: 'balanced' }).replace(/\x1b\[[0-9;]*m/g, '');
    assert.ok(balanced.includes('2h 0m 91%'));
    assert.ok(balanced.includes('3d 11h 64%'));
    assert.equal(balanced.includes('2d 7h 5%'), false);
    assert.ok(balanced.includes('ttl 42s'));

    const compact = formatCliStatusLine(payload, { preset: 'compact' }).replace(/\x1b\[[0-9;]*m/g, '');
    assert.ok(compact.includes('2h 0m 91%'));
    assert.equal(compact.includes('ttl 42s'), false);
    assert.equal(compact.includes('agents '), false);

    const full = formatCliStatusLine(payload, { preset: 'full' }).replace(/\x1b\[[0-9;]*m/g, '');
    assert.ok(full.includes('alt 5%'));
  });

  it('builds offline burn audit report with P50/P90 first-edit context and cold-cache penalty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-audit-'));
    try {
      const dbPath = join(dir, 'conversation_summaries.db');
      const brainDir = join(dir, 'brain');
      const dataDir = join(dir, 'data');
      const cid1 = '11111111-1111-4111-8111-111111111111';
      const cid2 = '22222222-2222-4222-8222-222222222222';
      mkdirSync(join(brainDir, cid1, '.system_generated', 'logs'), { recursive: true });
      mkdirSync(join(brainDir, cid2, '.system_generated', 'logs'), { recursive: true });

      writeFileSync(
        join(brainDir, cid1, '.system_generated', 'logs', 'transcript.jsonl'),
        [
          JSON.stringify({
            step_index: 0,
            model: 'gemini-4-neon-high',
            input_tokens: 40_000,
            cache_read_tokens: 0,
            output_tokens: 100,
            tool_calls: [{ name: 'read_file' }],
          }),
          JSON.stringify({
            step_index: 1,
            model: 'gemini-4-neon-high',
            input_tokens: 20_000,
            cache_read_tokens: 60_000,
            output_tokens: 200,
            tool_calls: [{ name: 'edit_file' }],
          }),
        ].join('\n'),
        'utf8'
      );
      writeFileSync(
        join(brainDir, cid2, '.system_generated', 'logs', 'transcript.jsonl'),
        JSON.stringify({
          step_index: 0,
          model: 'gemini-4-carbon-high',
          input_tokens: 250_000,
          cache_read_tokens: 0,
          output_tokens: 300,
          tool_calls: [{ name: 'write_file' }],
        }) + '\n',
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
        CREATE TABLE conversation_parents (
          conversation_id TEXT PRIMARY KEY,
          parent_id TEXT NOT NULL
        );
      `);
      db.prepare(`INSERT INTO conversation_summaries (conversation_id, title, step_count, last_modified_time) VALUES (?, ?, ?, ?)`).run(
        cid1, 'Sess One', 2, '2026-12-01 02:00:00+00:00'
      );
      db.prepare(`INSERT INTO conversation_summaries (conversation_id, title, step_count, last_modified_time) VALUES (?, ?, ?, ?)`).run(
        cid2, 'Sess Two', 1, '2026-12-01 03:00:00+00:00'
      );
      db.close();

      const report = buildAuditReport({ dbPath, brainDir, dataDir, nowMs: Date.parse('2026-12-01T04:00:00Z') });
      assert.equal(report.sessionsScanned, 2);
      assert.equal(report.firstEditSampleCount, 2);
      assert.equal(report.firstEditP50, 80_000);
      assert.equal(report.firstEditP90, 250_000);
      // cid1: 60k uncached Neon * (3.0 - 0.3) = 0.162; cid2: 250k uncached Carbon >200k * (8.0 - 0.8) = 1.80 -> 1.962
      assert.ok(report.coldCachePenaltyUsd >= 1.96);

      const text = formatAuditReportText(report);
      assert.ok(text.includes('AGY Usage Monitor'));
      assert.ok(text.includes('80.0k'));
      assert.ok(text.includes('Sess Two'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

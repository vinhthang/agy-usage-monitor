import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  isValidConversationId,
  readTranscriptHints,
  readTranscriptSteps,
  resolveSafeTranscriptPath,
} from '../src/core/transcript-reader.ts';
import { SqliteTrajectoryLedger } from '../src/core/sqlite-ledger.ts';

describe('transcript-reader & read-only sqlite-ledger', () => {
  it('parses transcript.jsonl while safely ignoring truncated trailing lines', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-tx-'));
    try {
      const txPath = join(dir, 'transcript.jsonl');
      writeFileSync(
        txPath,
        [
          JSON.stringify({
            step_index: 0,
            type: 'USER_INPUT',
            status: 'DONE',
            created_at: '2026-12-01T02:00:00Z',
            content: 'hello',
          }),
          JSON.stringify({
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            status: 'DONE',
            created_at: '2026-12-01T02:00:01Z',
            model: 'gemini-4-neon-high',
            input_tokens: 1000,
            cache_read_tokens: 4000,
            output_tokens: 200,
            thinking: 'thought',
            tool_calls: [{ name: 'read_file' }],
          }),
          '{"step_index":2,"incomplete":',
        ].join('\n'),
        'utf8'
      );

      const rows = readTranscriptSteps(txPath, {
        id: 'main',
        name: 'Main Agent',
        role: 'coordinator',
        isMain: true,
      });
      assert.equal(rows.length, 1);
      assert.equal(rows[0].contextTokens, 5000);
      assert.equal(rows[0].cacheHitPct, 80);
      assert.equal(rows[0].outputTokens, 200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates conversationId UUIDs against traversal and tail-caps oversized transcripts', () => {
    assert.equal(isValidConversationId('7aee133b-15a1-4cb9-96b5-ba620c4c574e'), true);
    assert.equal(isValidConversationId('../etc/passwd'), false);
    assert.equal(isValidConversationId('not-a-uuid'), false);

    const brainDir = join(tmpdir(), 'agy-brain-safe');
    assert.equal(resolveSafeTranscriptPath(brainDir, '../etc/passwd'), null);
    assert.ok(
      resolveSafeTranscriptPath(brainDir, '7aee133b-15a1-4cb9-96b5-ba620c4c574e')?.includes(
        '7aee133b-15a1-4cb9-96b5-ba620c4c574e'
      )
    );

    const dir = mkdtempSync(join(tmpdir(), 'agy-tx-cap-'));
    try {
      const txPath = join(dir, 'transcript.jsonl');
      const longLines = Array.from({ length: 8 }, (_, idx) =>
        JSON.stringify({
          step_index: idx,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-neon-high',
          input_tokens: 1000 + idx,
          cache_read_tokens: 2000,
          output_tokens: 100,
        })
      ).join('\n');
      writeFileSync(txPath, `${longLines}\n`, 'utf8');

      const rows = readTranscriptSteps(
        txPath,
        { id: 'main', name: 'Main Agent', role: 'coordinator', isMain: true },
        undefined,
        { maxBytes: 350 }
      );
      assert.ok(rows.length > 0 && rows.length < 8);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads conversation_summaries.db strictly read-only and maps subagent parents', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-db-'));
    try {
      const dbPath = join(dir, 'conversation_summaries.db');
      const dataDir = join(dir, 'data');
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT PRIMARY KEY,
          title TEXT NOT NULL DEFAULT "",
          step_count INTEGER NOT NULL DEFAULT 0,
          last_modified_time DATETIME NOT NULL,
          workspace_uris TEXT NOT NULL DEFAULT "",
          status TEXT NOT NULL DEFAULT "",
          source TEXT NOT NULL DEFAULT "",
          project_id TEXT NOT NULL DEFAULT "",
          agent_name TEXT NOT NULL DEFAULT "",
          parent_conversation_id TEXT NOT NULL DEFAULT "",
          nesting_depth INTEGER NOT NULL DEFAULT 0,
          not_fully_idle NUMERIC NOT NULL DEFAULT 0,
          last_user_input_time DATETIME NOT NULL DEFAULT ""
        );
        CREATE TABLE conversation_parents (
          conversation_id TEXT PRIMARY KEY,
          parent_id TEXT NOT NULL
        );
      `);
      db.prepare(`
        INSERT INTO conversation_summaries
        (conversation_id, title, step_count, last_modified_time, workspace_uris, status, agent_name, parent_conversation_id, nesting_depth, last_user_input_time)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'root-1',
        'Main Session',
        12,
        '2026-12-01 02:30:00+00:00',
        'file:///tmp/demo-project',
        'CASCADE_RUN_STATUS_RUNNING',
        '',
        '',
        0,
        '2026-12-01 02:29:00+00:00'
      );
      db.prepare(`
        INSERT INTO conversation_summaries
        (conversation_id, title, step_count, last_modified_time, workspace_uris, status, agent_name, parent_conversation_id, nesting_depth, last_user_input_time)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'child-1',
        'Research Subagent',
        5,
        '2026-12-01 02:30:10+00:00',
        'file:///tmp/demo-project',
        'CASCADE_RUN_STATUS_IDLE',
        'research',
        '',
        1,
        '2026-12-01 02:30:00+00:00'
      );
      db.prepare(`INSERT INTO conversation_parents (conversation_id, parent_id) VALUES (?, ?)`).run(
        'child-1',
        'root-1'
      );
      db.close();

      const ledger = new SqliteTrajectoryLedger({ dbPath, dataDir });
      const snap = ledger.listSessions();
      assert.equal(snap.sqliteConnected, true);
      assert.equal(snap.roots.length, 1);
      assert.equal(snap.roots[0].conversationId, 'root-1');
      assert.equal(snap.roots[0].subagentCount, 1);
      assert.deepEqual(snap.roots[0].childIds, ['child-1']);
      assert.equal(snap.roots[0].workspace, 'demo-project');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('extracts user requests, touched files, and char buckets via readTranscriptHints', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-hints-'));
    try {
      const txPath = join(dir, 'transcript.jsonl');
      writeFileSync(
        txPath,
        [
          JSON.stringify({
            step_index: 0,
            type: 'USER_INPUT',
            content: '<USER_REQUEST>\nFix cache TTL leak\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime: now\n</ADDITIONAL_METADATA>',
          }),
          JSON.stringify({
            step_index: 1,
            type: 'USER_INPUT',
            content: 'Follow-up prompt\n<USER_SETTINGS_CHANGE>\nModel changed to Carbon\n</USER_SETTINGS_CHANGE>',
          }),
          JSON.stringify({
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            thinking: 'Checking src/core/pricing.ts',
            content: 'Updating pricing logic',
            tool_calls: [{ name: 'read_file', args: { Path: '/repo/src/core/pricing.ts' } }],
          }),
          JSON.stringify({
            step_index: 2,
            type: 'GENERIC',
            content: '1: export const X = 1;\n'.repeat(20),
          }),
        ].join('\n'),
        'utf8'
      );

      const hints = readTranscriptHints(txPath);
      assert.deepEqual(hints.recentUserRequests, ['Fix cache TTL leak', 'Follow-up prompt']);
      assert.deepEqual(hints.touchedFiles, ['/repo/src/core/pricing.ts']);
      assert.ok(hints.charBuckets.toolOutputs > hints.charBuckets.userPrompts);
      assert.ok(hints.charBuckets.assistantAndThinking > 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('falls back to immutable read-only SQLite URI when WAL DB lives in read-only directory without -shm', () => {
    if (process.platform === 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'agy-wal-ro-'));
    const roDir = join(dir, 'locked');
    mkdirSync(roDir, { recursive: true });
    try {
      const dbPath = join(roDir, 'conversation_summaries.db');
      const dataDir = join(dir, 'data');
      const db = new DatabaseSync(dbPath);
      db.exec(`
        PRAGMA journal_mode = WAL;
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
      db.prepare(`
        INSERT INTO conversation_summaries (conversation_id, title, step_count, last_modified_time)
        VALUES ('wal-ro-1', 'Immutable WAL', 2, '2026-12-01 02:30:00+00:00')
      `).run();
      db.close();

      chmodSync(roDir, 0o555);
      const ledger = new SqliteTrajectoryLedger({ dbPath, dataDir });
      const snap = ledger.listSessions();
      assert.equal(snap.sqliteConnected, true);
      assert.equal(snap.roots.length, 1);
      assert.equal(snap.roots[0].conversationId, 'wal-ro-1');
    } finally {
      chmodSync(roDir, 0o755);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

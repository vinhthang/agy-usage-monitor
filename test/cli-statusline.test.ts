import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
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
    assert.ok(plain.includes('wk 50%'));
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
});

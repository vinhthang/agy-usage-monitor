import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildQuotaPools } from '../src/core/quota-pools.ts';

describe('quota-pools & even-pace marker', () => {
  it('groups clientModelConfigs into pools and computes linear pace delta', () => {
    const nowMs = Date.parse('2026-12-01T02:00:00Z');
    const pools = buildQuotaPools(
      [
        {
          label: 'Gemini 4 Neon (High)',
          modelId: 'gemini-4-neon-high',
          quotaInfo: { remainingFraction: 0.75, resetTime: '2026-12-01T04:30:00Z' }, // 2.5h = 50% of 5h window
        },
        {
          label: 'Gemini 4 Carbon (High)',
          modelId: 'gemini-4-carbon-high',
          quotaInfo: { remainingFraction: 0.75, resetTime: '2026-12-01T04:30:00Z' },
        },
        {
          label: 'Claude Opus 5.5 (High)',
          modelId: 'claude-opus-5-5-high',
          quotaInfo: { remainingFraction: 0.4, resetTime: '2026-12-04T14:00:00Z' }, // 3.5d = 50% of 7d window
        },
      ],
      nowMs
    );

    assert.equal(pools.length, 2);
    const gemini = pools.find((p) => p.poolId === 'gemini-4');
    assert.ok(gemini);
    assert.equal(gemini.remainingPct, 75);
    assert.equal(gemini.windowDurationSec, 18000);
    assert.equal(gemini.expectedRemainingPct, 50);
    assert.equal(gemini.paceDeltaPct, 25); // 25% ahead of pace (under budget)
    assert.equal(gemini.models.length, 2);

    const claude = pools.find((p) => p.poolId === 'claude-gpt');
    assert.ok(claude);
    assert.equal(claude.remainingPct, 40);
    assert.equal(claude.windowDurationSec, 604800);
    assert.equal(claude.expectedRemainingPct, 50);
    assert.equal(claude.paceDeltaPct, -10); // burning 10% faster than linear pace
  });
});

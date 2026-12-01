import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildQuotaPools, buildQuotaPoolsFromSummary } from '../src/core/quota-pools.ts';

describe('quota-pools & even-pace marker', () => {
  it('groups clientModelConfigs into Gemini 4 and Claude & GPT pools with linear pace delta', () => {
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
          label: 'Gemini 4 Hydrogen (High)',
          modelId: 'gemini-4-hydrogen-high',
          quotaInfo: { remainingFraction: 0.75, resetTime: '2026-12-01T04:30:00Z' },
        },
        {
          label: 'Orchestrator (Neon)',
          modelId: 'gemini-pro-orchestrator-neon',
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
    assert.equal(gemini.models.length, 4);

    const claude = pools.find((p) => p.poolId === 'claude-gpt');
    assert.ok(claude);
    assert.equal(claude.remainingPct, 40);
    assert.equal(claude.windowDurationSec, 604800);
    assert.equal(claude.expectedRemainingPct, 50);
    assert.equal(claude.paceDeltaPct, -10); // burning 10% faster than linear pace
  });

  it('separates >5h weekly Gemini buckets as Gemini 4 (Weekly) without legacy codename pools', () => {
    const nowMs = Date.parse('2026-12-01T02:00:00Z');
    const pools = buildQuotaPools(
      [
        {
          label: 'Gemini 4 Neon (High)',
          modelId: 'gemini-4-neon-high',
          quotaInfo: { remainingFraction: 0.9, resetTime: '2026-12-01T05:00:00Z' },
        },
        {
          label: 'Gemini 4 Hydrogen (High)',
          modelId: 'gemini-4-hydrogen-high',
          quotaInfo: { remainingFraction: 0.6, resetTime: '2026-12-07T02:00:00Z' },
        },
      ],
      nowMs
    );

    assert.equal(pools.length, 2);
    assert.ok(pools.some((p) => p.poolId === 'gemini-4' && p.label === 'Gemini 4'));
    assert.ok(pools.some((p) => p.poolId === 'gemini-4-weekly' && p.label === 'Gemini 4 (Weekly)'));
  });

  it('builds dual 5h + weekly buckets from RetrieveUserQuotaSummary and handles disabled/proto3-zero buckets', () => {
    const nowMs = Date.parse('2026-12-01T03:32:00Z');
    const pools = buildQuotaPoolsFromSummary(
      {
        response: {
          groups: [
            {
              displayName: 'Gemini Models',
              description:
                'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Orchestrator (Neon), Orchestrator (Carbon), Orchestrator (Argon)',
              buckets: [
                {
                  bucketId: 'gemini-weekly',
                  displayName: 'Weekly Limit Remaining',
                  description: 'Used some weekly limit',
                  window: 'weekly',
                  remainingFraction: 0.50097656,
                  resetTime: '2026-12-03T07:47:13Z',
                },
                {
                  bucketId: 'gemini-5h',
                  displayName: 'Five Hour Limit Remaining',
                  description: 'Used some 5h limit',
                  window: '5h',
                  remainingFraction: 0.9224709,
                  resetTime: '2026-12-01T04:01:40Z',
                },
              ],
            },
            {
              displayName: 'Claude and GPT models',
              description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5',
              buckets: [
                {
                  bucketId: '3p-weekly',
                  displayName: 'Weekly Limit Remaining',
                  description: 'Weekly limit reached',
                  window: 'weekly',
                  // Proto3 omitted remainingFraction when 0 with future resetTime
                  resetTime: '2026-12-03T07:47:36Z',
                },
                {
                  bucketId: '3p-5h',
                  displayName: 'Five Hour Limit Remaining',
                  description: '5h limit does not apply while weekly is exhausted',
                  window: '5h',
                  remainingFraction: 1,
                  disabled: true,
                },
              ],
            },
          ],
        },
      },
      nowMs
    );

    assert.equal(pools.length, 2);
    const gemini = pools.find((p) => p.poolId === 'gemini-4');
    assert.ok(gemini);
    assert.equal(gemini.fiveHour?.remainingPct, 92.2);
    assert.equal(gemini.weekly?.remainingPct, 50.1);
    assert.equal(gemini.remainingPct, 50.1);
    assert.equal(gemini.buckets.length, 2);
    assert.equal(gemini.models.some((m) => /argon/i.test(m)), false);

    const claude = pools.find((p) => p.poolId === 'claude-gpt');
    assert.ok(claude);
    assert.equal(claude.weekly?.remainingPct, 0);
    assert.equal(claude.fiveHour?.disabled, true);
    assert.equal(claude.remainingPct, 0);
  });
});

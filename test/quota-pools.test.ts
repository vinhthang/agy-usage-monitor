import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildQuotaPools, buildQuotaPoolsFromSummary } from '../src/core/quota-pools.ts';
import { QuotaVelocityTracker } from '../src/core/quota-tracker.ts';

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
    assert.equal(gemini.models.some((m) => /argon/i.test(m)), true);

    const claude = pools.find((p) => p.poolId === 'claude-gpt');
    assert.ok(claude);
    assert.equal(claude.weekly?.remainingPct, 0);
    assert.equal(claude.fiveHour?.disabled, true);
    assert.equal(claude.remainingPct, 0);
  });

  it('tracks rolling burn-rate runway and serves stale cached quotas when LS is offline', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-qtrack-'));
    try {
      const tracker = new QuotaVelocityTracker({ dataDir: dir });
      const t0 = Date.parse('2026-12-01T02:00:00Z');
      const makePool = (pct: number, resetSec: number) =>
        buildQuotaPools(
          [{ label: 'Gemini 4 Neon', modelId: 'gemini-4-neon', quotaInfo: { remainingFraction: pct / 100, resetTime: new Date(t0 + resetSec * 1000).toISOString() } }],
          t0
        );

      tracker.recordAndEnrich(makePool(90, 14_400), t0);
      const t1 = t0 + 5 * 60 * 1000; // +5 min
      const res1 = tracker.recordAndEnrich(makePool(80, 14_100), t1);
      assert.equal(res1.stale, false);
      assert.ok((res1.pools[0].burnRatePctPerHour ?? 0) >= 119 && (res1.pools[0].burnRatePctPerHour ?? 0) <= 121);
      assert.ok((res1.pools[0].exhaustsInSeconds ?? 0) >= 2350 && (res1.pools[0].exhaustsInSeconds ?? 0) <= 2450);

      // Simulate quota reset jump (80% -> 100%), then a fresh 2% drop over 1m (= 120%/hr)
      const t2 = t1 + 60_000;
      const resReset = tracker.recordAndEnrich(makePool(100, 18_000), t2);
      assert.equal(resReset.pools[0].burnRatePctPerHour ?? null, null);
      const t3 = t2 + 60_000;
      const resAfterReset = tracker.recordAndEnrich(makePool(98, 17_940), t3);
      assert.ok((resAfterReset.pools[0].burnRatePctPerHour ?? 0) >= 119 && (resAfterReset.pools[0].burnRatePctPerHour ?? 0) <= 121);

      // Re-instantiate tracker offline (LS unreachable -> empty live pools)
      const trackerReloaded = new QuotaVelocityTracker({ dataDir: dir });
      const tOffline = t3 + 120_000;
      const offline = trackerReloaded.recordAndEnrich([], tOffline);
      assert.equal(offline.stale, true);
      assert.equal(offline.pools.length, 1);
      assert.equal(offline.pools[0].remainingPct, 98);
      assert.equal(offline.pools[0].staleAgeSeconds, 120);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

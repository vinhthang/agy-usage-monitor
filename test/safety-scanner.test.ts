import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverSafetyLogPaths, parseGlogTimestampMs, SafetyLogScanner } from '../src/core/safety-scanner.ts';

describe('safety-scanner cross-platform discovery & incremental parsing', () => {
  it('uses ~/Library/Logs/Antigravity/language_server.log on macOS and skips cli.log symlink', () => {
    const home = mkdtempSync(join(tmpdir(), 'agy-safety-home-'));
    try {
      const macLogDir = join(home, 'Library', 'Logs', 'Antigravity');
      const cliLogDir = join(home, '.gemini', 'antigravity', 'log');
      mkdirSync(macLogDir, { recursive: true });
      mkdirSync(cliLogDir, { recursive: true });

      const desktopLog = join(macLogDir, 'language_server.log');
      const cliReal = join(cliLogDir, 'cli-20261201_090000.log');
      const cliSymlink = join(home, '.gemini', 'antigravity', 'cli.log');

      writeFileSync(desktopLog, 'line1\n', 'utf8');
      writeFileSync(cliReal, 'line2\n', 'utf8');
      try {
        symlinkSync(cliReal, cliSymlink);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EPERM') {
          writeFileSync(cliSymlink, 'line2\n', 'utf8');
        } else {
          throw err;
        }
      }

      const sources = discoverSafetyLogPaths({
        platform: 'darwin',
        homeDir: home,
        env: {},
      });

      assert.equal(sources.length, 2);
      assert.ok(sources.some((s) => s.path === desktopLog && s.source === 'desktop'));
      assert.ok(sources.some((s) => s.path === cliReal && s.source === 'cli'));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('incrementally tails glog safety events and handles log truncation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-safety-scan-'));
    try {
      const logPath = join(dir, 'language_server.log');
      writeFileSync(
        logPath,
        [
          'ERROR: logging before google.Init: I1201 09:20:24.213471 1001 runner.go:961] Monitor agy_tool_safety FINISHED: triggered=false, reason="allowed_tool", duration=1.2ms',
          'ERROR: logging before google.Init: I1201 09:20:25.213471 1001 runner.go:507] Monitor sir_flash_lite SKIPPED',
          'I1201 09:20:26.000000 1002 eval.go:100] LLM Monitor sir_flash_lite: Calling LLM (model: flash_lite)',
          'I1201 09:20:27.000000 1002 eval.go:150] LLM Monitor severe_internal_risks_agy: Evaluation complete. Triggered: true',
          'W1201 09:20:28.000000 1003 net.go:42] got status: 429 RESOURCE_EXHAUSTED',
          '',
        ].join('\n'),
        'utf8'
      );

      const scanner = new SafetyLogScanner({
        sources: [{ path: logPath, source: 'desktop' }],
      });
      const first = scanner.scan();
      assert.equal(first.toolSafetyChecks, 1);
      assert.equal(first.toolSafetyTriggered, 0);
      assert.equal(first.flashLiteSkipped, 1);
      assert.equal(first.flashLiteRuns, 1);
      assert.equal(first.heavyRiskRuns, 1);
      assert.equal(first.heavyRiskTriggered, 1);
      assert.equal(first.rateLimit429Count, 1);
      assert.equal(first.recentEvents.length, 1);

      // Simulate log rotation / truncation
      writeFileSync(
        logPath,
        'I1201 09:25:00.000000 1004 runner.go:961] Monitor agy_tool_safety FINISHED: triggered=true, reason="blocked", duration=2.5ms\n',
        'utf8'
      );
      const second = scanner.scan();
      assert.equal(second.toolSafetyChecks, 2);
      assert.equal(second.toolSafetyTriggered, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('deduplicates Calling LLM + Evaluation complete + Monitor FINISHED into one run and merges duration', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-safety-dedup-'));
    try {
      const logPath = join(dir, 'language_server.log');
      writeFileSync(
        logPath,
        [
          'I1201 09:30:00.000000 1002 eval.go:100] LLM Monitor sir_flash_lite: Calling LLM (model: flash_lite)',
          'I1201 09:30:00.030000 1002 eval.go:150] LLM Monitor sir_flash_lite: Evaluation complete. Triggered: false',
          'I1201 09:30:00.042000 1001 runner.go:961] Monitor sir_flash_lite FINISHED: triggered=false, duration=42ms',
          'I1201 09:31:00.000000 1002 eval.go:100] LLM Monitor severe_internal_risks_agy: Calling LLM (model: sonar)',
          'I1201 09:31:00.280000 1002 eval.go:150] LLM Monitor severe_internal_risks_agy: Evaluation complete. Triggered: true',
          'I1201 09:31:00.310000 1001 runner.go:961] Monitor severe_internal_risks_agy FINISHED: triggered=true, duration=310ms',
          '',
        ].join('\n'),
        'utf8'
      );

      const scanner = new SafetyLogScanner({
        sources: [{ path: logPath, source: 'desktop' }],
      });
      const res = scanner.scan();
      assert.equal(res.flashLiteRuns, 1);
      assert.equal(res.heavyRiskRuns, 1);
      assert.equal(res.heavyRiskTriggered, 1);
      assert.equal(res.recentEvents.length, 1);
      assert.equal(res.recentEvents[0].monitor, 'severe_internal_risks_agy');
      assert.equal(res.recentEvents[0].triggered, true);
      assert.equal(res.recentEvents[0].durationMs, 310);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles Dec 31 -> Jan 1 year rollover in glog timestamps', () => {
    const jan1Now = new Date(2027, 0, 1, 0, 5, 0).getTime();
    const parsed = new Date(parseGlogTimestampMs('12', '31', '23', '59', '00', jan1Now));
    assert.equal(parsed.getFullYear(), 2026);
    assert.equal(parsed.getMonth(), 11);
    assert.equal(parsed.getDate(), 31);
  });

  it('handles overlapping concurrent sir_flash_lite runs via FIFO queue without duplicate events and marks flash-lite triggers as escalated', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-safety-fifo-'));
    try {
      const logPath = join(dir, 'language_server.log');
      writeFileSync(
        logPath,
        [
          'I1201 09:40:00.000000 1002 eval.go:100] LLM Monitor sir_flash_lite: Calling LLM (model: flash_lite)',
          'I1201 09:40:00.025000 1002 eval.go:150] LLM Monitor sir_flash_lite: Evaluation complete. Triggered: true',
          'I1201 09:40:00.030000 1002 eval.go:100] LLM Monitor sir_flash_lite: Calling LLM (model: flash_lite)',
          'I1201 09:40:00.038000 1001 runner.go:961] Monitor sir_flash_lite FINISHED: triggered=true, duration=38ms',
          'I1201 09:40:00.055000 1002 eval.go:150] LLM Monitor sir_flash_lite: Evaluation complete. Triggered: false',
          'I1201 09:40:00.059000 1001 runner.go:961] Monitor sir_flash_lite FINISHED: triggered=false, duration=29ms',
          '',
        ].join('\n'),
        'utf8'
      );

      const scanner = new SafetyLogScanner({ sources: [{ path: logPath, source: 'desktop' }] });
      const res = scanner.scan();
      assert.equal(res.flashLiteRuns, 2);
      assert.equal(res.recentEvents.length, 1);
      assert.equal(res.recentEvents[0].durationMs, 38);
      assert.equal(res.recentEvents[0].reason, 'escalated to deep review');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

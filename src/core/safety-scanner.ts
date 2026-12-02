import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SafetyMonitorEvent, SafetyMonitorSummary } from './types.ts';

export interface SafetyLogSource {
  path: string;
  source: 'desktop' | 'cli';
}

const MAX_CLI_LOG_FILES = 8;
const MAX_INITIAL_TAIL_BYTES = 8 * 1024 * 1024;
const MAX_RECENT_EVENTS = 25;

const GLOG_RE =
  /^(?:ERROR:\s+logging before google\.Init:\s+)?([IWEF])(\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.(\d{3,6})\s+\d+\s+[^:\]]+:\d+\]\s*(.*)$/;
const TOOL_SAFETY_RE =
  /^Monitor\s+agy_tool_safety\s+FINISHED:\s*triggered=(true|false)\b(?:.*?reason="([^"]*)")?(?:.*?duration=([0-9.]+)(ns|µs|us|ms|s))?/i;
const MONITOR_SKIPPED_RE = /^Monitor\s+([^\s:]+)\s+SKIPPED\b/i;
const MONITOR_FINISHED_RE =
  /^Monitor\s+([^\s:]+)\s+FINISHED:\s*triggered=(true|false)\b(?:.*?duration=([0-9.]+)(ns|µs|us|ms|s))?/i;
const LLM_CALLING_RE = /^LLM Monitor\s+([^:]+):\s*Calling LLM\s*\(model:\s*([^)]+)\)/i;
const LLM_COMPLETE_RE = /^LLM Monitor\s+([^:]+):\s*Evaluation complete\.\s*Triggered:\s*(true|false)\b/i;
const RATE_429_RE = /RESOURCE_EXHAUSTED|\b(?:http\s*status|got\s+status|status)\s*[:=]?\s*429\b/i;

function parseDurationMs(rawVal: string | undefined, unit: string | undefined): number | null {
  if (!rawVal || !unit) return null;
  const n = Number(rawVal);
  if (!Number.isFinite(n)) return null;
  const u = unit.toLowerCase();
  if (u === 'ns') return n / 1_000_000;
  if (u === 'µs' || u === 'us') return n / 1000;
  if (u === 'ms') return n;
  if (u === 's') return n * 1000;
  return null;
}

export function parseGlogTimestampMs(
  mm: string, dd: string, hh: string, mi: string, ss: string, nowMs = Date.now()
): number {
  const now = new Date(nowMs);
  let d = new Date(now.getFullYear(), Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss));
  if (d.getTime() - nowMs > 86_400_000) {
    d = new Date(now.getFullYear() - 1, Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss));
  }
  return Number.isFinite(d.getTime()) ? d.getTime() : nowMs;
}

export function discoverSafetyLogPaths(options: {
  platform?: NodeJS.Platform;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
} = {}): SafetyLogSource[] {
  const platform = options.platform ?? process.platform;
  const home = options.homeDir ?? homedir();
  const env = options.env ?? process.env;
  const sources: SafetyLogSource[] = [];
  const seen = new Set<string>();

  const pushIfExists = (filePath: string, source: 'desktop' | 'cli') => {
    if (!filePath || seen.has(filePath)) return;
    if (existsSync(filePath)) {
      seen.add(filePath);
      sources.push({ path: filePath, source });
    }
  };

  if (platform === 'darwin') {
    pushIfExists(join(home, 'Library', 'Logs', 'Antigravity', 'language_server.log'), 'desktop');
  } else if (platform === 'win32') {
    if (env.APPDATA) pushIfExists(join(env.APPDATA, 'Antigravity', 'logs', 'language_server.log'), 'desktop');
    if (env.LOCALAPPDATA) {
      pushIfExists(join(env.LOCALAPPDATA, 'Antigravity', 'logs', 'language_server.log'), 'desktop');
    }
  } else {
    pushIfExists(join(home, '.config', 'Antigravity', 'logs', 'language_server.log'), 'desktop');
  }

  // Always check ~/.gemini/antigravity/log/cli-*.log (skip top-level cli.log symlink to prevent double counting)
  const geminiBase = env.ANTIGRAVITY_GEMINI_DIR || join(home, '.gemini');
  const cliLogDir = join(geminiBase, 'antigravity', 'log');
  if (existsSync(cliLogDir)) {
    try {
      const cliFiles = readdirSync(cliLogDir)
        .filter((name) => /^cli-.*\.log$/i.test(name))
        .map((name) => {
          const full = join(cliLogDir, name);
          try {
            return { full, mtimeMs: statSync(full).mtimeMs };
          } catch {
            return null;
          }
        })
        .filter((x): x is { full: string; mtimeMs: number } => x !== null)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, MAX_CLI_LOG_FILES);
      for (const item of cliFiles) {
        pushIfExists(item.full, 'cli');
      }
    } catch {
      // ignore unreadable log dir
    }
  }

  return sources;
}

interface PendingSafetyRun {
  countedRun: boolean;
  countedTrigger: boolean;
  event?: SafetyMonitorEvent;
}

export class SafetyLogScanner {
  private readonly explicitSources: SafetyLogSource[] | null;
  private readonly offsets = new Map<string, number>();
  private readonly remainders = new Map<string, string>();
  private readonly pendingRuns = new Map<string, PendingSafetyRun[]>();
  private state = {
    toolSafetyChecks: 0,
    toolSafetyTriggered: 0,
    flashLiteRuns: 0,
    flashLiteSkipped: 0,
    heavyRiskRuns: 0,
    heavyRiskTriggered: 0,
    rateLimit429Count: 0,
    recentEvents: [] as SafetyMonitorEvent[],
  };

  constructor(options: { sources?: SafetyLogSource[] } = {}) {
    this.explicitSources = options.sources ?? null;
  }

  scan(): SafetyMonitorSummary {
    const sources = this.explicitSources ?? discoverSafetyLogPaths();
    for (const src of sources) this.scanFile(src);
    return {
      ...this.state,
      sourcesScanned: sources.length,
      recentEvents: [...this.state.recentEvents],
      logPaths: sources.map((s) => s.path),
    };
  }

  private scanFile(src: SafetyLogSource): void {
    if (!existsSync(src.path)) return;
    let fd: number | null = null;
    try {
      fd = openSync(src.path, 'r');
      const size = fstatSync(fd).size;
      let offset = this.offsets.get(src.path) ?? 0;
      if (size < offset) {
        // Log rotated or truncated
        offset = 0;
        this.remainders.set(src.path, '');
      }
      if (offset === 0 && size > MAX_INITIAL_TAIL_BYTES) {
        offset = size - MAX_INITIAL_TAIL_BYTES;
      }
      const bytesToRead = size - offset;
      if (bytesToRead <= 0) return;

      const buf = Buffer.allocUnsafe(bytesToRead);
      const readBytes = readSync(fd, buf, 0, bytesToRead, offset);
      this.offsets.set(src.path, offset + readBytes);

      const text = (this.remainders.get(src.path) || '') + buf.subarray(0, readBytes).toString('utf8');
      const lines = text.split('\n');
      const trailing = lines.pop() ?? '';
      this.remainders.set(src.path, trailing);

      for (const line of lines) {
        this.processLine(line, src.source);
      }
    } catch {
      // ignore transient read errors on rotating logs
    } finally {
      if (fd !== null) {
        try { closeSync(fd); } catch { /* ignore */ }
      }
    }
  }

  private pushEvent(ev: SafetyMonitorEvent): void {
    this.state.recentEvents.unshift(ev);
    if (this.state.recentEvents.length > MAX_RECENT_EVENTS) {
      this.state.recentEvents.length = MAX_RECENT_EVENTS;
    }
  }

  private recordRunAndTrigger(nl: string, incRun: boolean, incTrig: boolean): void {
    if (incRun) {
      if (nl.includes('flash_lite')) this.state.flashLiteRuns += 1;
      if (nl.includes('severe_internal_risks')) this.state.heavyRiskRuns += 1;
    }
    if (incTrig && nl.includes('severe_internal_risks')) this.state.heavyRiskTriggered += 1;
  }

  private processLine(line: string, source: 'desktop' | 'cli'): void {
    if (!line.includes('Monitor ') && !line.includes('LLM Monitor ') && !line.includes('429') && !line.includes('RESOURCE_EXHAUSTED')) {
      return;
    }
    if (RATE_429_RE.test(line)) this.state.rateLimit429Count += 1;

    const glog = GLOG_RE.exec(line.trim());
    const msg = glog ? glog[8] : line.trim();
    const tsMs = glog ? parseGlogTimestampMs(glog[2], glog[3], glog[4], glog[5], glog[6]) : Date.now();

    const toolMatch = TOOL_SAFETY_RE.exec(msg);
    if (toolMatch) {
      const triggered = toolMatch[1].toLowerCase() === 'true';
      this.state.toolSafetyChecks += 1;
      if (triggered) {
        this.state.toolSafetyTriggered += 1;
        this.pushEvent({ timestampMs: tsMs, source, monitor: 'agy_tool_safety', model: 'rule', triggered: true, reason: toolMatch[2] || 'triggered', durationMs: parseDurationMs(toolMatch[3], toolMatch[4]) });
      }
      return;
    }

    const skipMatch = MONITOR_SKIPPED_RE.exec(msg);
    if (skipMatch) {
      if (skipMatch[1].toLowerCase().includes('flash_lite')) this.state.flashLiteSkipped += 1;
      return;
    }

    const callMatch = LLM_CALLING_RE.exec(msg);
    if (callMatch) {
      const nl = callMatch[1].toLowerCase();
      const key = `${source}:${nl}`;
      this.recordRunAndTrigger(nl, true, false);
      const q = this.pendingRuns.get(key) ?? [];
      q.push({ countedRun: true, countedTrigger: false });
      if (q.length > 16) q.shift();
      this.pendingRuns.set(key, q);
      return;
    }

    const evalMatch = LLM_COMPLETE_RE.exec(msg);
    if (evalMatch) {
      const [name, trigRaw] = [evalMatch[1], evalMatch[2]];
      const nl = name.toLowerCase();
      const key = `${source}:${nl}`;
      const triggered = trigRaw.toLowerCase() === 'true';
      const isHeavy = nl.includes('severe_internal_risks');
      const q = this.pendingRuns.get(key) ?? [];
      let pending = q.find((p) => !p.event);
      if (!pending) {
        pending = { countedRun: false, countedTrigger: false };
        q.push(pending);
      }
      this.recordRunAndTrigger(nl, !pending.countedRun, triggered && !pending.countedTrigger);
      pending.countedRun = true;
      if (triggered && isHeavy) pending.countedTrigger = true;
      if (triggered || isHeavy) {
        const reason = triggered ? (isHeavy ? 'flagged' : 'escalated to deep review') : 'clear';
        pending.event = { timestampMs: tsMs, source, monitor: name, model: isHeavy ? 'sonar' : 'flash_lite', triggered, reason, durationMs: null };
        this.pushEvent(pending.event);
      }
      this.pendingRuns.set(key, q);
      return;
    }

    const finMatch = MONITOR_FINISHED_RE.exec(msg);
    if (finMatch) {
      const [name, trigRaw] = [finMatch[1], finMatch[2]];
      const nl = name.toLowerCase();
      const key = `${source}:${nl}`;
      const triggered = trigRaw.toLowerCase() === 'true';
      const q = this.pendingRuns.get(key);
      const pending = q?.shift();
      if (q && q.length === 0) this.pendingRuns.delete(key);
      const durMs = parseDurationMs(finMatch[3], finMatch[4]);
      this.recordRunAndTrigger(nl, !pending?.countedRun, triggered && !pending?.countedTrigger);
      if (pending?.event) {
        if (durMs !== null) pending.event.durationMs = durMs;
      } else if (!pending && triggered) {
        this.pushEvent({ timestampMs: tsMs, source, monitor: name, model: nl.includes('severe') ? 'sonar' : 'monitor', triggered: true, reason: nl.includes('flash_lite') ? 'escalated to deep review' : 'triggered', durationMs: durMs });
      }
    }
  }
}

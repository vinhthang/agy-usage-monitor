import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fmtDurationSec } from '../ui/format.ts';

export interface CliStatusLinePayload {
  model?: { id?: string; display_name?: string; effort?: string } | null;
  context_window?: {
    total_input_tokens?: number;
    total_output_tokens?: number;
    context_window_size?: number;
    used_percentage?: number;
    remaining_percentage?: number;
  } | null;
  quota?: Record<
    string,
    {
      remaining_fraction?: number;
      remaining_amount?: number;
      reset_in_seconds?: number;
      disabled?: boolean;
    }
  >;
  agent_state?: string;
  subagents?: Array<{ name?: string; role?: string; status?: string }>;
  cost?: { total_usd?: number; subagent_usd?: number };
  terminal_width?: number;
}

const ANSI_RESET = '\x1b[0m';
const ANSI_DIM = '\x1b[38;2;148;163;184m';
const ANSI_GREEN = '\x1b[38;2;52;211;153m';
const ANSI_AMBER = '\x1b[38;2;251;191;36m';
const ANSI_RED = '\x1b[38;2;248;113;113m';
const ANSI_CYAN = '\x1b[38;2;56;189;248m';

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*m/g, '');
}

function colorForRemainingPct(pct: number): string {
  if (pct <= 15) return ANSI_RED;
  if (pct <= 35) return ANSI_AMBER;
  return ANSI_GREEN;
}

function colorForContextPct(pct: number): string {
  if (pct >= 85) return ANSI_RED;
  if (pct >= 65) return ANSI_AMBER;
  return ANSI_CYAN;
}

export function getStatusLineConfigSnippet(scriptPath?: string) {
  const resolved =
    scriptPath || join(dirname(fileURLToPath(import.meta.url)), 'cli-statusline.mjs');
  return {
    statusLine: {
      type: 'command',
      command: `node "${resolved}"`,
      enabled: true,
      padding: 0,
      stack_with_default: false,
    },
  };
}

export function formatCliStatusLine(payload: CliStatusLinePayload): string {
  const parts: string[] = [];

  const state = String(payload.agent_state || 'idle').trim();
  const stateColor = state === 'error' ? ANSI_RED : state === 'working' || state === 'tool_use' ? ANSI_CYAN : ANSI_GREEN;
  parts.push(`${stateColor}● ${state}${ANSI_RESET}`);

  const modelName = payload.model?.display_name || payload.model?.id;
  if (modelName) {
    parts.push(`${ANSI_CYAN}${modelName}${ANSI_RESET}`);
  }

  const ctxPct = payload.context_window?.used_percentage;
  if (typeof ctxPct === 'number' && Number.isFinite(ctxPct)) {
    const rounded = Math.round(ctxPct);
    parts.push(`${colorForContextPct(rounded)}ctx ${rounded}%${ANSI_RESET}`);
  }

  if (payload.quota && typeof payload.quota === 'object') {
    let min5hPct: number | null = null;
    let min5hResetSec: number | null = null;
    let minWkPct: number | null = null;
    let minOtherPct: number | null = null;
    for (const [key, q] of Object.entries(payload.quota)) {
      if (!q || q.disabled || typeof q.remaining_fraction !== 'number' || !Number.isFinite(q.remaining_fraction)) {
        continue;
      }
      const pct = Math.round(Math.max(0, Math.min(1, q.remaining_fraction)) * 100);
      const kl = key.toLowerCase();
      if (kl.includes('weekly') || (typeof q.reset_in_seconds === 'number' && q.reset_in_seconds > 18_000)) {
        if (minWkPct === null || pct < minWkPct) minWkPct = pct;
      } else if (kl.includes('5h') || (typeof q.reset_in_seconds === 'number' && q.reset_in_seconds <= 18_000)) {
        if (min5hPct === null || pct < min5hPct) {
          min5hPct = pct;
          min5hResetSec = typeof q.reset_in_seconds === 'number' && Number.isFinite(q.reset_in_seconds)
            ? q.reset_in_seconds
            : null;
        }
      } else if (minOtherPct === null || pct < minOtherPct) {
        minOtherPct = pct;
      }
    }
    if (min5hPct !== null) {
      const lbl = min5hResetSec !== null ? fmtDurationSec(min5hResetSec) : '5h';
      parts.push(`${colorForRemainingPct(min5hPct)}${lbl} ${min5hPct}%${ANSI_RESET}`);
    }
    if (minWkPct !== null) {
      parts.push(`${colorForRemainingPct(minWkPct)}wk ${minWkPct}%${ANSI_RESET}`);
    }
    if (min5hPct === null && minWkPct === null && minOtherPct !== null) {
      parts.push(`${colorForRemainingPct(minOtherPct)}quota ${minOtherPct}%${ANSI_RESET}`);
    }
  }

  const subs = Array.isArray(payload.subagents) ? payload.subagents : [];
  if (subs.length > 0) {
    const running = subs.filter((s) => s?.status === 'running').length;
    parts.push(`${ANSI_DIM}agents ${running}/${subs.length}${ANSI_RESET}`);
  }

  const usd = payload.cost?.total_usd;
  if (typeof usd === 'number' && Number.isFinite(usd) && usd > 0) {
    parts.push(`${ANSI_DIM}$${usd.toFixed(3)}${ANSI_RESET}`);
  }

  const maxWidth =
    typeof payload.terminal_width === 'number' && payload.terminal_width > 20
      ? Math.floor(payload.terminal_width)
      : 160;

  let out = parts.join(` ${ANSI_DIM}·${ANSI_RESET} `);
  while (stripAnsi(out).length > maxWidth && parts.length > 1) {
    parts.pop();
    out = parts.join(` ${ANSI_DIM}·${ANSI_RESET} `);
  }
  if (stripAnsi(out).length > maxWidth) {
    out = stripAnsi(out).slice(0, Math.max(1, maxWidth - 1)) + '…';
  }
  return out;
}

async function runCli(): Promise<void> {
  if (process.argv.includes('--print-config')) {
    process.stdout.write(`${JSON.stringify(getStatusLineConfigSnippet(), null, 2)}\n`);
    return;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  let parsed: CliStatusLinePayload = {};
  if (raw) {
    try {
      parsed = JSON.parse(raw) as CliStatusLinePayload;
    } catch {
      parsed = {};
    }
  }
  process.stdout.write(`${formatCliStatusLine(parsed)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch(() => {
    process.stdout.write('● idle\n');
  });
}

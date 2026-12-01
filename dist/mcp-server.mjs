// src/core/aggregator.ts
import { homedir as homedir4 } from "node:os";
import { join as join4 } from "node:path";

// src/core/analytics.ts
function normalizeRange(raw) {
  if (raw === "1d" || raw === "7d" || raw === "14d" || raw === "30d" || raw === "all") {
    return raw;
  }
  return "7d";
}
function rangeCutoffMs(range, nowMs) {
  if (range === "1d") return nowMs - 24 * 3600 * 1e3;
  if (range === "7d") return nowMs - 7 * 24 * 3600 * 1e3;
  if (range === "14d") return nowMs - 14 * 24 * 3600 * 1e3;
  if (range === "30d") return nowMs - 30 * 24 * 3600 * 1e3;
  return 0;
}
function toDateKey(ms) {
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}
function addDailyPoint(target, dateKey, uncached, cached, out, cost) {
  const prev = target.get(dateKey) || {
    dateKey,
    tokens: 0,
    uncachedInputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    sessions: 0
  };
  prev.tokens += uncached + cached + out;
  prev.uncachedInputTokens += uncached;
  prev.cacheReadTokens += cached;
  prev.outputTokens += out;
  prev.costUsd += cost;
  prev.sessions += 1;
  target.set(dateKey, prev);
}
function buildAnalyticsSummary(roots, allById, range, nowMs) {
  const cutoff = rangeCutoffMs(range, nowMs);
  const heatmapCutoff = nowMs - 90 * 24 * 3600 * 1e3;
  let totalTokens = 0;
  let totalUncachedInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;
  let sessionCount = 0;
  const dailyMap = /* @__PURE__ */ new Map();
  const heatmapMap = /* @__PURE__ */ new Map();
  const modelMap = /* @__PURE__ */ new Map();
  const workspaceMap = /* @__PURE__ */ new Map();
  const sessionRows = [];
  for (const root of roots) {
    const members = [
      root,
      ...root.childIds.map((id) => allById.get(id)).filter((x) => Boolean(x))
    ];
    let sessUncached = 0;
    let sessCached = 0;
    let sessOut = 0;
    let sessCost = 0;
    for (const m of members) {
      sessUncached += m.totalUncachedInputTokens;
      sessCached += m.totalCacheReadTokens;
      sessOut += m.totalOutputTokens;
      sessCost += m.totalCostUsd ?? 0;
    }
    const sessTok = sessUncached + sessCached + sessOut;
    if (root.lastModifiedMs >= heatmapCutoff && sessTok > 0) {
      addDailyPoint(heatmapMap, toDateKey(root.lastModifiedMs), sessUncached, sessCached, sessOut, sessCost);
    }
    if (root.lastModifiedMs < cutoff) continue;
    sessionCount += 1;
    totalUncachedInputTokens += sessUncached;
    totalCacheReadTokens += sessCached;
    totalOutputTokens += sessOut;
    totalTokens += sessTok;
    totalCostUsd += sessCost;
    if (root.lastModifiedMs > 0) {
      addDailyPoint(dailyMap, toDateKey(root.lastModifiedMs), sessUncached, sessCached, sessOut, sessCost);
    }
    const modelKey = root.primaryModelId || "unknown";
    const mPrev = modelMap.get(modelKey) || {
      key: modelKey,
      label: root.primaryModelLabel || modelKey,
      tokens: 0,
      cacheReadTokens: 0,
      costUsd: 0,
      count: 0
    };
    mPrev.tokens += sessTok;
    mPrev.cacheReadTokens += sessCached;
    mPrev.costUsd += sessCost;
    mPrev.count += 1;
    modelMap.set(modelKey, mPrev);
    const wsKey = root.workspace || "(no workspace)";
    const wPrev = workspaceMap.get(wsKey) || {
      key: wsKey,
      label: wsKey,
      tokens: 0,
      cacheReadTokens: 0,
      costUsd: 0,
      count: 0
    };
    wPrev.tokens += sessTok;
    wPrev.cacheReadTokens += sessCached;
    wPrev.costUsd += sessCost;
    wPrev.count += 1;
    workspaceMap.set(wsKey, wPrev);
    if (sessTok > 0) {
      sessionRows.push({
        key: root.conversationId,
        label: root.title,
        tokens: sessTok,
        cacheReadTokens: sessCached,
        costUsd: sessCost,
        count: root.stepCount
      });
    }
  }
  const totalCtx = totalUncachedInputTokens + totalCacheReadTokens;
  const overallCacheHitPct = totalCtx > 0 ? totalCacheReadTokens / totalCtx * 100 : 0;
  const cacheSavingsUsd = totalCacheReadTokens > 0 && totalCostUsd > 0 ? totalCostUsd * 0.45 : 0;
  return {
    range,
    totalTokens,
    totalUncachedInputTokens,
    totalCacheReadTokens,
    totalOutputTokens,
    totalCostUsd,
    cacheSavingsUsd,
    overallCacheHitPct,
    sessionCount,
    dailySeries: Array.from(dailyMap.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
    heatmapDays: Array.from(heatmapMap.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
    topModels: Array.from(modelMap.values()).sort((a, b) => b.tokens - a.tokens).slice(0, 10),
    topWorkspaces: Array.from(workspaceMap.values()).sort((a, b) => b.tokens - a.tokens).slice(0, 10),
    topSessions: sessionRows.sort((a, b) => b.tokens - a.tokens).slice(0, 10)
  };
}
function exportSessionMarkdown(snapshot) {
  const lines = [];
  const s = snapshot.activeSession;
  lines.push("# AGY Usage Monitor Report");
  lines.push(`Generated: ${new Date(snapshot.generatedAtMs).toISOString()}`);
  lines.push("");
  if (s) {
    lines.push(`## Active Session: ${s.title}`);
    lines.push(`- Conversation ID: \`${s.conversationId}\``);
    lines.push(`- Model: ${s.primaryModelLabel} | Workspace: ${s.workspace || "N/A"}`);
    lines.push(
      `- Avg Speed: ${s.avgTps !== null ? `${s.avgTps.toFixed(1)} tok/s` : "N/A"} | Avg TTFT: ${s.avgTtftMs !== null ? `${Math.round(s.avgTtftMs)} ms` : "N/A"}`
    );
    lines.push(
      `- Tokens: uncached=${s.totalUncachedInputTokens}, cache_read=${s.totalCacheReadTokens}, output=${s.totalOutputTokens}`
    );
    lines.push(
      `- Latest Context: ${s.latestContextTokens} (${s.latestCacheHitPct !== null ? `${s.latestCacheHitPct.toFixed(1)}% cached` : "N/A"})`
    );
    lines.push(`- Estimated Cost: ${s.totalCostUsd !== null ? `$${s.totalCostUsd.toFixed(4)}` : "Unknown pricing"}`);
    lines.push("");
  }
  if (snapshot.quotaPools.length > 0) {
    lines.push("## Quota Pools");
    for (const q of snapshot.quotaPools) {
      const pace = q.paceDeltaPct !== null ? ` | pace ${q.paceDeltaPct >= 0 ? "+" : ""}${q.paceDeltaPct}%` : "";
      lines.push(`- **${q.label}**: ${q.remainingPct}% remaining${pace}`);
    }
    lines.push("");
  }
  lines.push("## Safety Monitor");
  lines.push(
    `- Tool safety checks: ${snapshot.safety.toolSafetyChecks} (${snapshot.safety.toolSafetyTriggered} triggered) | Heavy risk runs: ${snapshot.safety.heavyRiskRuns} | HTTP 429: ${snapshot.safety.rateLimit429Count}`
  );
  return lines.join("\n");
}

// src/core/ls-client.ts
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
function isLoopbackAddress(rawAddr) {
  const clean = String(rawAddr || "").trim();
  if (!clean) return false;
  try {
    const parsed = new URL(clean.includes("://") ? clean : `http://${clean}`);
    const host = parsed.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}
function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return true;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}
function discoverLsEndpoint(options = {}) {
  const env = options.env ?? process.env;
  const envAddr = String(env.ANTIGRAVITY_LS_ADDRESS || "").trim();
  const envToken = String(env.ANTIGRAVITY_CSRF_TOKEN || "").trim();
  if (envAddr && isLoopbackAddress(envAddr)) {
    return { addr: envAddr, csrfToken: envToken, source: "env" };
  }
  const geminiDir = env.ANTIGRAVITY_GEMINI_DIR || join(options.homeDir ?? homedir(), ".gemini");
  const candidateDirs = [
    join(geminiDir, "antigravity", "daemon"),
    join(geminiDir, "antigravity-cli", "daemon")
  ];
  const candidates = [];
  for (const dir of candidateDirs) {
    if (!existsSync(dir)) continue;
    try {
      for (const name of readdirSync(dir)) {
        if (!/^hub_.*\.json$/i.test(name)) continue;
        const full = join(dir, name);
        try {
          const parsed = JSON.parse(readFileSync(full, "utf8"));
          if (!isPidAlive(parsed.pid)) continue;
          const port = Number(parsed.httpPort);
          const token = String(parsed.csrfToken || "").trim();
          if (!Number.isInteger(port) || port <= 0 || port > 65535 || !token) continue;
          const mtimeMs = statSync(full).mtimeMs;
          candidates.push({ mtimeMs, addr: `127.0.0.1:${port}`, csrfToken: token });
        } catch {
        }
      }
    } catch {
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (candidates.length === 0) return null;
  return { addr: candidates[0].addr, csrfToken: candidates[0].csrfToken, source: "hub" };
}
var LsClient = class {
  cachedEndpoint = null;
  timeoutMs;
  constructor(options = {}) {
    this.timeoutMs = options.timeoutMs ?? 3e3;
  }
  getEndpoint(forceRefresh = false) {
    if (!this.cachedEndpoint || forceRefresh) {
      this.cachedEndpoint = discoverLsEndpoint();
    }
    return this.cachedEndpoint;
  }
  async callRpc(method, body = {}) {
    let ep = this.getEndpoint(false);
    if (!ep) {
      throw new Error("Language Server endpoint unavailable");
    }
    const doFetch = async (endpoint) => {
      if (!isLoopbackAddress(endpoint.addr)) {
        throw new Error("Refusing non-loopback LS address");
      }
      const base = endpoint.addr.includes("://") ? endpoint.addr : `http://${endpoint.addr}`;
      return fetch(`${base}/exa.language_server_pb.LanguageServerService/${method}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...endpoint.csrfToken ? { "x-codeium-csrf-token": endpoint.csrfToken } : {}
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    };
    let res;
    try {
      res = await doFetch(ep);
      if (res.status === 401 || res.status === 403) {
        ep = this.getEndpoint(true);
        if (!ep) throw new Error(`HTTP ${res.status}`);
        res = await doFetch(ep);
      }
    } catch (err) {
      const code = err?.cause?.code || err?.code;
      if (code === "ECONNREFUSED") {
        ep = this.getEndpoint(true);
        if (ep) {
          res = await doFetch(ep);
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }
    if (!res.ok) {
      throw new Error(`LS RPC ${method} returned HTTP ${res.status}`);
    }
    return await res.json();
  }
  async getUserStatus() {
    return this.callRpc("GetUserStatus", {});
  }
  async getCascadeTrajectory(cascadeId) {
    return this.callRpc("GetCascadeTrajectory", { cascadeId });
  }
};

// src/core/pricing.ts
var MODEL_PRICING_TABLE = {
  "gemini-4-neon": { input: 2, cacheRead: 0.2, output: 12, family: "gemini", label: "Gemini 4 Neon" },
  "gemini-4-carbon": { input: 1.5, cacheRead: 0.15, output: 10, family: "gemini", label: "Gemini 4 Carbon" },
  "gemini-4-hydrogen": { input: 0.3, cacheRead: 0.03, output: 2.5, family: "gemini", label: "Gemini 4 Hydrogen" },
  "gemini-4-argon": { input: 0.15, cacheRead: 0.015, output: 0.6, family: "gemini", label: "Gemini 4 Argon" },
  "gemini-pro-orchestrator": { input: 2, cacheRead: 0.2, output: 12, family: "gemini", label: "Orchestrator" },
  "claude-opus-5-5": { input: 15, cacheRead: 1.5, output: 75, family: "claude", label: "Claude Opus 5.5" },
  "claude-sonnet-5-5": { input: 3, cacheRead: 0.3, output: 15, family: "claude", label: "Claude Sonnet 5.5" },
  "claude-opus-4-5": { input: 15, cacheRead: 1.5, output: 75, family: "claude", label: "Claude Opus 4.5" },
  "claude-sonnet-4-5": { input: 3, cacheRead: 0.3, output: 15, family: "claude", label: "Claude Sonnet 4.5" },
  "gpt-5": { input: 2.5, cacheRead: 0.25, output: 10, family: "gpt", label: "GPT-5" }
};
var KNOWN_PREFIXES = Object.keys(MODEL_PRICING_TABLE).sort((a, b) => b.length - a.length);
function buildDynamicModelMap(configs = []) {
  const map = /* @__PURE__ */ new Map();
  for (const cfg of configs) {
    const alias = String(cfg?.modelOrAlias?.model || cfg?.modelOrAlias?.alias || "").trim();
    const modelId = String(cfg?.modelId || "").trim();
    const label = String(cfg?.label || modelId || alias).trim();
    if (!alias && !modelId) continue;
    const identity = classifyModelId(modelId || alias, label);
    if (alias) map.set(alias, { ...identity, rawModel: alias });
    if (modelId) map.set(modelId, { ...identity, rawModel: modelId });
  }
  return map;
}
function detectFamily(lowerId) {
  if (lowerId.includes("gemini") || lowerId.includes("orchestrator")) return "gemini";
  if (lowerId.includes("claude")) return "claude";
  if (lowerId.includes("gpt") || lowerId.startsWith("o1") || lowerId.startsWith("o3")) return "gpt";
  return "unknown";
}
function classifyModelId(rawOrId, customLabel) {
  const clean = String(rawOrId || "").trim();
  const lower = clean.toLowerCase();
  const family = detectFamily(lower);
  const label = customLabel && customLabel.trim() ? customLabel.trim() : clean || "Unknown";
  return {
    rawModel: clean,
    modelId: clean || "unknown",
    label,
    family
  };
}
function resolveModelIdentity(rawModel, dynamicMap) {
  const raw = String(rawModel || "").trim();
  if (!raw) {
    return { rawModel: "", modelId: "unknown", label: "Unknown", family: "unknown" };
  }
  const hit = dynamicMap?.get(raw);
  if (hit) return hit;
  const normalized = raw.toLowerCase().replace(/^models\//, "");
  if (dynamicMap?.has(normalized)) {
    return dynamicMap.get(normalized);
  }
  for (const prefix of KNOWN_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}-`) || normalized.startsWith(`${prefix}_`)) {
      const rate = MODEL_PRICING_TABLE[prefix];
      return {
        rawModel: raw,
        modelId: normalized,
        label: rate.label,
        family: rate.family
      };
    }
  }
  return classifyModelId(raw);
}
function findModelPricing(modelId) {
  const normalized = String(modelId || "").trim().toLowerCase().replace(/^models\//, "");
  if (!normalized) return null;
  if (MODEL_PRICING_TABLE[normalized]) return MODEL_PRICING_TABLE[normalized];
  for (const prefix of KNOWN_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}-`) || normalized.startsWith(`${prefix}_`)) {
      return MODEL_PRICING_TABLE[prefix];
    }
  }
  return null;
}
function estimateStepCostUsd(modelId, uncachedInputTokens, cacheReadTokens, outputTokens) {
  const rate = findModelPricing(modelId);
  if (!rate) return null;
  const uncached = Math.max(0, Number(uncachedInputTokens) || 0);
  const cached = Math.max(0, Number(cacheReadTokens) || 0);
  const out = Math.max(0, Number(outputTokens) || 0);
  const inputUsd = uncached / 1e6 * rate.input;
  const cacheReadUsd = cached / 1e6 * rate.cacheRead;
  const outputUsd = out / 1e6 * rate.output;
  const uncachedEquivalent = cached / 1e6 * rate.input;
  const cacheSavedUsd = Math.max(0, uncachedEquivalent - cacheReadUsd);
  return {
    totalUsd: inputUsd + cacheReadUsd + outputUsd,
    inputUsd,
    cacheReadUsd,
    outputUsd,
    cacheSavedUsd
  };
}

// src/core/quota-pools.ts
var FIVE_HOURS_SEC = 5 * 3600;
var SEVEN_DAYS_SEC = 7 * 24 * 3600;
function classifyPool(modelId, label, resetInSeconds) {
  const id = `${modelId} ${label}`.toLowerCase();
  if (id.includes("orchestrator") && (resetInSeconds === null || resetInSeconds <= FIVE_HOURS_SEC)) {
    return { poolId: "gemini-4", label: "Gemini 4" };
  }
  if (id.includes("argon")) {
    return { poolId: "gemini-4-argon", label: "Gemini 4 Argon" };
  }
  if (id.includes("gemini") || id.includes("orchestrator")) {
    return { poolId: "gemini-4", label: "Gemini 4" };
  }
  if (id.includes("claude") || id.includes("gpt") || id.includes("opus") || id.includes("sonnet")) {
    return { poolId: "claude-gpt", label: "Claude & GPT" };
  }
  const fallback = label.split(/\s+\(/)[0]?.trim() || modelId || "Other";
  return { poolId: fallback.toLowerCase().replace(/[^a-z0-9]+/g, "-"), label: fallback };
}
function clampPct(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}
function buildQuotaPools(configs = [], nowMs = Date.now()) {
  const buckets = /* @__PURE__ */ new Map();
  for (const cfg of configs) {
    const q = cfg?.quotaInfo;
    if (!q || typeof q.remainingFraction !== "number" || !Number.isFinite(q.remainingFraction)) {
      continue;
    }
    const modelId = String(cfg.modelId || cfg.modelOrAlias?.model || "").trim();
    const modelLabel = String(cfg.label || modelId || "Unknown").trim();
    const remainingPct = clampPct(q.remainingFraction * 100);
    const resetTimeIso = typeof q.resetTime === "string" && q.resetTime.trim() ? q.resetTime.trim() : null;
    const resetMs = resetTimeIso ? Date.parse(resetTimeIso) : NaN;
    const resetInSeconds = Number.isFinite(resetMs) && resetMs > 0 ? Math.max(0, Math.round((resetMs - nowMs) / 1e3)) : null;
    const { poolId, label } = classifyPool(modelId, modelLabel, resetInSeconds);
    const existing = buckets.get(poolId);
    if (!existing) {
      buckets.set(poolId, {
        poolId,
        label,
        remainingPct,
        resetTimeIso,
        resetInSeconds,
        models: /* @__PURE__ */ new Set([modelLabel])
      });
    } else {
      existing.models.add(modelLabel);
      if (remainingPct < existing.remainingPct) {
        existing.remainingPct = remainingPct;
      }
      if (resetInSeconds !== null && (existing.resetInSeconds === null || resetInSeconds < existing.resetInSeconds)) {
        existing.resetInSeconds = resetInSeconds;
        existing.resetTimeIso = resetTimeIso;
      }
    }
  }
  const argon = buckets.get("gemini-4-argon");
  const gemini = buckets.get("gemini-4");
  if (argon && gemini && Math.abs(argon.remainingPct - gemini.remainingPct) <= 0.01 && argon.resetTimeIso === gemini.resetTimeIso && (argon.resetInSeconds === null || argon.resetInSeconds <= FIVE_HOURS_SEC)) {
    for (const m of argon.models) gemini.models.add(m);
    buckets.delete("gemini-4-argon");
  }
  const out = [];
  for (const b of buckets.values()) {
    const windowDurationSec = b.resetInSeconds !== null && b.resetInSeconds > FIVE_HOURS_SEC ? SEVEN_DAYS_SEC : FIVE_HOURS_SEC;
    const expectedRemainingPct = b.resetInSeconds !== null ? Number(clampPct(b.resetInSeconds / windowDurationSec * 100).toFixed(1)) : null;
    const remainingRounded = Number(b.remainingPct.toFixed(1));
    const paceDeltaPct = expectedRemainingPct !== null ? Number((remainingRounded - expectedRemainingPct).toFixed(1)) : null;
    out.push({
      poolId: b.poolId,
      label: b.label,
      remainingPct: remainingRounded,
      resetTimeIso: b.resetTimeIso,
      resetInSeconds: b.resetInSeconds,
      windowDurationSec,
      expectedRemainingPct,
      paceDeltaPct,
      models: Array.from(b.models)
    });
  }
  out.sort((a, b) => a.remainingPct - b.remainingPct || a.label.localeCompare(b.label));
  return out;
}

// src/core/safety-scanner.ts
import { closeSync, existsSync as existsSync2, fstatSync, openSync, readdirSync as readdirSync2, readSync, statSync as statSync2 } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { join as join2 } from "node:path";
var MAX_CLI_LOG_FILES = 8;
var MAX_INITIAL_TAIL_BYTES = 8 * 1024 * 1024;
var MAX_RECENT_EVENTS = 25;
var GLOG_RE = /^(?:ERROR:\s+logging before google\.Init:\s+)?([IWEF])(\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.(\d{3,6})\s+\d+\s+[^:\]]+:\d+\]\s*(.*)$/;
var TOOL_SAFETY_RE = /^Monitor\s+agy_tool_safety\s+FINISHED:\s*triggered=(true|false)\b(?:.*?reason="([^"]*)")?(?:.*?duration=([0-9.]+)(ns|µs|us|ms|s))?/i;
var MONITOR_SKIPPED_RE = /^Monitor\s+([^\s:]+)\s+SKIPPED\b/i;
var MONITOR_FINISHED_RE = /^Monitor\s+([^\s:]+)\s+FINISHED:\s*triggered=(true|false)\b(?:.*?duration=([0-9.]+)(ns|µs|us|ms|s))?/i;
var LLM_CALLING_RE = /^LLM Monitor\s+([^:]+):\s*Calling LLM\s*\(model:\s*([^)]+)\)/i;
var LLM_COMPLETE_RE = /^LLM Monitor\s+([^:]+):\s*Evaluation complete\.\s*Triggered:\s*(true|false)\b/i;
var RATE_429_RE = /RESOURCE_EXHAUSTED|\b(?:http\s*status|got\s+status|status)\s*[:=]?\s*429\b/i;
function parseDurationMs(rawVal, unit) {
  if (!rawVal || !unit) return null;
  const n = Number(rawVal);
  if (!Number.isFinite(n)) return null;
  const u = unit.toLowerCase();
  if (u === "ns") return n / 1e6;
  if (u === "\xB5s" || u === "us") return n / 1e3;
  if (u === "ms") return n;
  if (u === "s") return n * 1e3;
  return null;
}
function parseGlogTimestampMs(mm, dd, hh, mi, ss) {
  const now = /* @__PURE__ */ new Date();
  const yr = now.getFullYear();
  const d = new Date(yr, Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss));
  return Number.isFinite(d.getTime()) ? d.getTime() : Date.now();
}
function discoverSafetyLogPaths(options = {}) {
  const platform = options.platform ?? process.platform;
  const home = options.homeDir ?? homedir2();
  const env = options.env ?? process.env;
  const sources = [];
  const seen = /* @__PURE__ */ new Set();
  const pushIfExists = (filePath, source) => {
    if (!filePath || seen.has(filePath)) return;
    if (existsSync2(filePath)) {
      seen.add(filePath);
      sources.push({ path: filePath, source });
    }
  };
  if (platform === "darwin") {
    pushIfExists(join2(home, "Library", "Logs", "Antigravity", "language_server.log"), "desktop");
  } else if (platform === "win32") {
    if (env.APPDATA) pushIfExists(join2(env.APPDATA, "Antigravity", "logs", "language_server.log"), "desktop");
    if (env.LOCALAPPDATA) {
      pushIfExists(join2(env.LOCALAPPDATA, "Antigravity", "logs", "language_server.log"), "desktop");
    }
  } else {
    pushIfExists(join2(home, ".config", "Antigravity", "logs", "language_server.log"), "desktop");
  }
  const geminiBase = env.ANTIGRAVITY_GEMINI_DIR || join2(home, ".gemini");
  const cliLogDir = join2(geminiBase, "antigravity", "log");
  if (existsSync2(cliLogDir)) {
    try {
      const cliFiles = readdirSync2(cliLogDir).filter((name) => /^cli-.*\.log$/i.test(name)).map((name) => {
        const full = join2(cliLogDir, name);
        try {
          return { full, mtimeMs: statSync2(full).mtimeMs };
        } catch {
          return null;
        }
      }).filter((x) => x !== null).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_CLI_LOG_FILES);
      for (const item of cliFiles) {
        pushIfExists(item.full, "cli");
      }
    } catch {
    }
  }
  return sources;
}
var SafetyLogScanner = class {
  explicitSources;
  offsets = /* @__PURE__ */ new Map();
  remainders = /* @__PURE__ */ new Map();
  state = {
    toolSafetyChecks: 0,
    toolSafetyTriggered: 0,
    flashLiteRuns: 0,
    flashLiteSkipped: 0,
    heavyRiskRuns: 0,
    heavyRiskTriggered: 0,
    rateLimit429Count: 0,
    recentEvents: []
  };
  constructor(options = {}) {
    this.explicitSources = options.sources ?? null;
  }
  scan() {
    const sources = this.explicitSources ?? discoverSafetyLogPaths();
    for (const src of sources) {
      this.scanFile(src);
    }
    return {
      sourcesScanned: sources.length,
      toolSafetyChecks: this.state.toolSafetyChecks,
      toolSafetyTriggered: this.state.toolSafetyTriggered,
      flashLiteRuns: this.state.flashLiteRuns,
      flashLiteSkipped: this.state.flashLiteSkipped,
      heavyRiskRuns: this.state.heavyRiskRuns,
      heavyRiskTriggered: this.state.heavyRiskTriggered,
      rateLimit429Count: this.state.rateLimit429Count,
      recentEvents: [...this.state.recentEvents],
      logPaths: sources.map((s) => s.path)
    };
  }
  scanFile(src) {
    if (!existsSync2(src.path)) return;
    let fd = null;
    try {
      fd = openSync(src.path, "r");
      const size = fstatSync(fd).size;
      let offset = this.offsets.get(src.path) ?? 0;
      if (size < offset) {
        offset = 0;
        this.remainders.set(src.path, "");
      }
      if (offset === 0 && size > MAX_INITIAL_TAIL_BYTES) {
        offset = size - MAX_INITIAL_TAIL_BYTES;
      }
      const bytesToRead = size - offset;
      if (bytesToRead <= 0) return;
      const buf = Buffer.allocUnsafe(bytesToRead);
      const readBytes = readSync(fd, buf, 0, bytesToRead, offset);
      this.offsets.set(src.path, offset + readBytes);
      const text = (this.remainders.get(src.path) || "") + buf.subarray(0, readBytes).toString("utf8");
      const lines = text.split("\n");
      const trailing = lines.pop() ?? "";
      this.remainders.set(src.path, trailing);
      for (const line of lines) {
        this.processLine(line, src.source);
      }
    } catch {
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
        }
      }
    }
  }
  pushEvent(ev) {
    this.state.recentEvents.unshift(ev);
    if (this.state.recentEvents.length > MAX_RECENT_EVENTS) {
      this.state.recentEvents.length = MAX_RECENT_EVENTS;
    }
  }
  processLine(line, source) {
    if (!line.includes("Monitor ") && !line.includes("LLM Monitor ") && !line.includes("429") && !line.includes("RESOURCE_EXHAUSTED")) {
      return;
    }
    if (RATE_429_RE.test(line)) {
      this.state.rateLimit429Count += 1;
    }
    const glog = GLOG_RE.exec(line.trim());
    const msg = glog ? glog[8] : line.trim();
    const tsMs = glog ? parseGlogTimestampMs(glog[2], glog[3], glog[4], glog[5], glog[6]) : Date.now();
    const toolMatch = TOOL_SAFETY_RE.exec(msg);
    if (toolMatch) {
      const triggered = toolMatch[1].toLowerCase() === "true";
      this.state.toolSafetyChecks += 1;
      if (triggered) {
        this.state.toolSafetyTriggered += 1;
        this.pushEvent({
          timestampMs: tsMs,
          source,
          monitor: "agy_tool_safety",
          model: "rule",
          triggered: true,
          reason: toolMatch[2] || "triggered",
          durationMs: parseDurationMs(toolMatch[3], toolMatch[4])
        });
      }
      return;
    }
    const skipMatch = MONITOR_SKIPPED_RE.exec(msg);
    if (skipMatch) {
      if (skipMatch[1].toLowerCase().includes("flash_lite")) {
        this.state.flashLiteSkipped += 1;
      }
      return;
    }
    const callMatch = LLM_CALLING_RE.exec(msg);
    if (callMatch) {
      const name = callMatch[1].toLowerCase();
      if (name.includes("flash_lite")) this.state.flashLiteRuns += 1;
      return;
    }
    const evalMatch = LLM_COMPLETE_RE.exec(msg);
    if (evalMatch) {
      const name = evalMatch[1];
      const triggered = evalMatch[2].toLowerCase() === "true";
      const isHeavy = name.toLowerCase().includes("severe_internal_risks");
      if (isHeavy) {
        this.state.heavyRiskRuns += 1;
        if (triggered) this.state.heavyRiskTriggered += 1;
      }
      if (triggered || isHeavy) {
        this.pushEvent({
          timestampMs: tsMs,
          source,
          monitor: name,
          model: isHeavy ? "sonar" : "flash_lite",
          triggered,
          reason: triggered ? "flagged" : "clear",
          durationMs: null
        });
      }
      return;
    }
    const finMatch = MONITOR_FINISHED_RE.exec(msg);
    if (finMatch) {
      const name = finMatch[1];
      const triggered = finMatch[2].toLowerCase() === "true";
      const nl = name.toLowerCase();
      if (nl.includes("flash_lite")) this.state.flashLiteRuns += 1;
      if (nl.includes("severe_internal_risks")) {
        this.state.heavyRiskRuns += 1;
        if (triggered) this.state.heavyRiskTriggered += 1;
      }
      if (triggered) {
        this.pushEvent({
          timestampMs: tsMs,
          source,
          monitor: name,
          model: nl.includes("severe") ? "sonar" : "monitor",
          triggered: true,
          reason: "triggered",
          durationMs: parseDurationMs(finMatch[3], finMatch[4])
        });
      }
    }
  }
};

// src/core/sqlite-ledger.ts
import { existsSync as existsSync4, mkdirSync, readFileSync as readFileSync3, renameSync, writeFileSync } from "node:fs";
import { homedir as homedir3 } from "node:os";
import { dirname, join as join3 } from "node:path";
import { DatabaseSync } from "node:sqlite";

// src/core/transcript-reader.ts
import { existsSync as existsSync3, readFileSync as readFileSync2 } from "node:fs";
function readTranscriptSteps(transcriptPath, agent, dynamicModelMap) {
  if (!transcriptPath || !existsSync3(transcriptPath)) return [];
  let text = "";
  try {
    text = readFileSync2(transcriptPath, "utf8");
  } catch {
    return [];
  }
  const rows = [];
  let prevContextTokens = 0;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]?.trim();
    if (!raw) continue;
    let entry;
    try {
      entry = JSON.parse(raw);
    } catch {
      continue;
    }
    const uncachedInputTokens = Math.max(0, Number(entry.input_tokens || 0) || 0);
    const cacheReadTokens = Math.max(0, Number(entry.cache_read_tokens || 0) || 0);
    const contextTokens = uncachedInputTokens + cacheReadTokens;
    const outputTokens = Math.max(0, Number(entry.output_tokens || 0) || 0);
    if (contextTokens === 0 && outputTokens === 0) continue;
    const stepIndex = Number.isInteger(entry.step_index) ? Number(entry.step_index) : i;
    const identity = resolveModelIdentity(entry.model || "", dynamicModelMap);
    const cacheHitPct = contextTokens > 0 ? cacheReadTokens / contextTokens * 100 : 0;
    const createdAtMs = entry.created_at ? Date.parse(entry.created_at) || 0 : 0;
    const toolNames = Array.isArray(entry.tool_calls) ? entry.tool_calls.map((t) => String(t?.name || t?.tool_name || "").trim()).filter(Boolean) : [];
    const anomalies = [];
    if (contextTokens >= 2e4 && cacheHitPct < 20) anomalies.push("low_cache");
    if (contextTokens >= 15e4) anomalies.push("context_spike");
    if (prevContextTokens >= 8e4 && contextTokens <= prevContextTokens * 0.55) {
      anomalies.push("compaction");
    }
    prevContextTokens = contextTokens;
    rows.push({
      stepKey: `${agent.id}:${stepIndex}`,
      stepIndex,
      agentId: agent.id,
      agentName: agent.name,
      isMainAgent: agent.isMain,
      type: String(entry.type || "PLANNER_RESPONSE"),
      status: String(entry.status || "DONE"),
      createdAtMs,
      modelId: identity.modelId,
      modelLabel: identity.label,
      uncachedInputTokens,
      cacheReadTokens,
      contextTokens,
      outputTokens,
      thinkingTokens: 0,
      responseTokens: outputTokens,
      cacheHitPct,
      ttftMs: null,
      genDurationMs: null,
      tps: null,
      cost: estimateStepCostUsd(identity.modelId, uncachedInputTokens, cacheReadTokens, outputTokens),
      toolNames,
      anomalies
    });
  }
  return rows;
}

// src/core/step-metrics.ts
function parseIsoTimeMs(raw) {
  if (typeof raw !== "string" || !raw.trim()) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}
function findGeneratingTimestampMs(step) {
  const viewable = parseIsoTimeMs(step.metadata?.viewableAt);
  if (viewable > 0) return viewable;
  const transitions = step.metadata?.internalMetadata?.statusTransitions || [];
  for (const t of transitions) {
    if (String(t?.updatedStatus || "").includes("GENERATING")) {
      const ts = parseIsoTimeMs(t.timestamp);
      if (ts > 0) return ts;
    }
  }
  return 0;
}
function extractTrajectoryStepMetrics(steps, agent, dynamicModelMap) {
  const rows = [];
  let prevContextTokens = 0;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (!step || typeof step !== "object") continue;
    const mu = step.metadata?.modelUsage;
    if (!mu) continue;
    const uncachedInputTokens = Math.max(0, Number(mu.inputTokens || 0) || 0);
    const cacheReadTokens = Math.max(0, Number(mu.cacheReadTokens || 0) || 0);
    const contextTokens = uncachedInputTokens + cacheReadTokens;
    const outputTokens = Math.max(0, Number(mu.outputTokens || 0) || 0);
    const thinkingTokens = Math.max(0, Number(mu.thinkingOutputTokens || 0) || 0);
    const responseTokens = Math.max(
      0,
      Number(mu.responseOutputTokens ?? Math.max(0, outputTokens - thinkingTokens)) || 0
    );
    if (contextTokens === 0 && outputTokens === 0) continue;
    const rawModel = mu.model || step.metadata?.generatorModel || "";
    const identity = resolveModelIdentity(rawModel, dynamicModelMap);
    const cacheHitPct = contextTokens > 0 ? cacheReadTokens / contextTokens * 100 : 0;
    const createdAtMs = parseIsoTimeMs(step.metadata?.createdAt);
    const firstTokMs = findGeneratingTimestampMs(step);
    const finishedMs = parseIsoTimeMs(step.metadata?.finishedGeneratingAt || step.metadata?.completedAt);
    const ttftMs = createdAtMs > 0 && firstTokMs > createdAtMs ? firstTokMs - createdAtMs : null;
    const genAnchorMs = firstTokMs > 0 ? firstTokMs : createdAtMs;
    const genDurationMs = genAnchorMs > 0 && finishedMs > genAnchorMs ? finishedMs - genAnchorMs : null;
    const tps = genDurationMs !== null && genDurationMs >= 50 && outputTokens > 0 ? outputTokens / (genDurationMs / 1e3) : null;
    const toolNames = (step.plannerResponse?.toolCalls || []).map((tc) => String(tc?.name || tc?.toolName || "").trim()).filter(Boolean);
    const anomalies = [];
    if (contextTokens >= 2e4 && cacheHitPct < 20) anomalies.push("low_cache");
    if (ttftMs !== null && ttftMs >= 1e4) anomalies.push("slow_ttft");
    if (contextTokens >= 15e4) anomalies.push("context_spike");
    if (prevContextTokens >= 8e4 && contextTokens <= prevContextTokens * 0.55) {
      anomalies.push("compaction");
    }
    prevContextTokens = contextTokens;
    rows.push({
      stepKey: `${agent.id}:${i}`,
      stepIndex: i,
      agentId: agent.id,
      agentName: agent.name,
      isMainAgent: agent.isMain,
      type: String(step.type || "PLANNER_RESPONSE"),
      status: String(step.status || "DONE"),
      createdAtMs,
      modelId: identity.modelId,
      modelLabel: identity.label,
      uncachedInputTokens,
      cacheReadTokens,
      contextTokens,
      outputTokens,
      thinkingTokens,
      responseTokens,
      cacheHitPct,
      ttftMs,
      genDurationMs,
      tps,
      cost: estimateStepCostUsd(identity.modelId, uncachedInputTokens, cacheReadTokens, outputTokens),
      toolNames,
      anomalies
    });
  }
  return rows;
}
function summarizeSessionSteps(rows) {
  let totalUncachedInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let totalThinkingTokens = 0;
  let totalCostUsd = 0;
  let hasCost = false;
  let weightedTokens = 0;
  let weightedGenSec = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  const modelCounts = /* @__PURE__ */ new Map();
  for (const r of rows) {
    totalUncachedInputTokens += r.uncachedInputTokens;
    totalCacheReadTokens += r.cacheReadTokens;
    totalOutputTokens += r.outputTokens;
    totalThinkingTokens += r.thinkingTokens;
    if (r.cost) {
      totalCostUsd += r.cost.totalUsd;
      hasCost = true;
    }
    if (!r.anomalies.includes("compaction") && r.genDurationMs && r.genDurationMs >= 50 && r.outputTokens > 0) {
      weightedTokens += r.outputTokens;
      weightedGenSec += r.genDurationMs / 1e3;
    }
    if (!r.anomalies.includes("compaction") && r.ttftMs !== null) {
      ttftSum += r.ttftMs;
      ttftCount += 1;
    }
    if (r.modelId && r.modelId !== "unknown") {
      const prev = modelCounts.get(r.modelId) || { count: 0, label: r.modelLabel };
      prev.count += 1;
      modelCounts.set(r.modelId, prev);
    }
  }
  const latest = rows.length > 0 ? rows[rows.length - 1] : null;
  let primaryModelId = latest?.modelId || "unknown";
  let primaryModelLabel = latest?.modelLabel || "Unknown";
  let bestCount = 0;
  for (const [id, info] of modelCounts.entries()) {
    if (info.count > bestCount) {
      bestCount = info.count;
      primaryModelId = id;
      primaryModelLabel = info.label;
    }
  }
  return {
    totalUncachedInputTokens,
    totalCacheReadTokens,
    totalOutputTokens,
    totalThinkingTokens,
    totalCostUsd: hasCost ? totalCostUsd : null,
    avgTps: weightedGenSec > 0 ? weightedTokens / weightedGenSec : null,
    avgTtftMs: ttftCount > 0 ? ttftSum / ttftCount : null,
    latestContextTokens: latest ? latest.contextTokens : 0,
    latestCacheHitPct: latest ? latest.cacheHitPct : null,
    primaryModelId,
    primaryModelLabel
  };
}

// src/core/sqlite-ledger.ts
function parseWorkspaceName(uris) {
  const first = String(uris || "").split(/[\s,]+/).map((s) => s.trim()).find(Boolean);
  if (!first) return "";
  try {
    const clean = first.startsWith("file://") ? decodeURIComponent(new URL(first).pathname) : first;
    const parts = clean.replace(/\/+$/, "").split("/").filter(Boolean);
    return parts[parts.length - 1] || clean;
  } catch {
    return first;
  }
}
function parseSqliteTimeMs(raw) {
  if (typeof raw !== "string" || !raw.trim()) return 0;
  const iso = raw.trim().replace(" ", "T");
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}
var SqliteTrajectoryLedger = class {
  dbPath;
  brainDir;
  cachePath;
  cache;
  constructor(options = {}) {
    const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join3(homedir3(), ".gemini");
    const agyDir = join3(geminiDir, "antigravity");
    this.dbPath = options.dbPath || join3(agyDir, "conversation_summaries.db");
    this.brainDir = options.brainDir || join3(agyDir, "brain");
    const dataDir = options.dataDir || process.env.AGY_USAGE_MONITOR_DATA_DIR || join3(agyDir, "plugin_data", "agy-usage-monitor");
    this.cachePath = join3(dataDir, "ledger-cache.json");
    this.cache = this.loadCache();
  }
  loadCache() {
    try {
      if (existsSync4(this.cachePath)) {
        const parsed = JSON.parse(readFileSync3(this.cachePath, "utf8"));
        if (parsed?.version === 1 && parsed.sessions && typeof parsed.sessions === "object") {
          return parsed;
        }
      }
    } catch {
    }
    return { version: 1, sessions: {} };
  }
  saveCache() {
    try {
      mkdirSync(dirname(this.cachePath), { recursive: true });
      const tmp = `${this.cachePath}.tmp-${process.pid}`;
      writeFileSync(tmp, JSON.stringify(this.cache), "utf8");
      renameSync(tmp, this.cachePath);
    } catch {
    }
  }
  getCachedMetrics(conversationId) {
    return this.cache.sessions[conversationId];
  }
  updateCachedMetrics(conversationId, metrics) {
    this.cache.sessions[conversationId] = metrics;
  }
  listSessions(dynamicModelMap) {
    const allById = /* @__PURE__ */ new Map();
    const childrenByParent = /* @__PURE__ */ new Map();
    if (!existsSync4(this.dbPath)) {
      return { sqliteConnected: false, roots: [], allById, childrenByParent };
    }
    let rows = [];
    let db = null;
    try {
      db = new DatabaseSync(this.dbPath, { open: true, readOnly: true });
      db.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 250;");
      const stmt = db.prepare(`
        SELECT
          cs.conversation_id,
          cs.title,
          cs.step_count,
          cs.last_modified_time,
          cs.workspace_uris,
          cs.status,
          cs.agent_name,
          cs.parent_conversation_id,
          cs.nesting_depth,
          cs.last_user_input_time,
          cp.parent_id AS mapped_parent_id
        FROM conversation_summaries cs
        LEFT JOIN conversation_parents cp
          ON cp.conversation_id = cs.conversation_id
        ORDER BY cs.last_modified_time DESC
        LIMIT 500
      `);
      rows = stmt.all();
    } catch {
      return { sqliteConnected: false, roots: [], allById, childrenByParent };
    } finally {
      try {
        db?.close();
      } catch {
      }
    }
    let cacheDirty = false;
    for (const r of rows) {
      const id = String(r.conversation_id || "").trim();
      if (!id) continue;
      const lastModifiedMs = parseSqliteTimeMs(r.last_modified_time);
      const lastUserInputMs = parseSqliteTimeMs(r.last_user_input_time);
      const stepCount = Number(r.step_count || 0) || 0;
      const parentId = String(r.mapped_parent_id || r.parent_conversation_id || "").trim();
      let cached = this.cache.sessions[id];
      if (!cached || cached.stepCount !== stepCount || cached.lastModifiedMs !== lastModifiedMs) {
        const txPath = join3(this.brainDir, id, ".system_generated", "logs", "transcript.jsonl");
        if (existsSync4(txPath)) {
          const steps = readTranscriptSteps(
            txPath,
            {
              id,
              name: r.agent_name || (parentId ? "Subagent" : "Main Agent"),
              role: r.agent_name || "agent",
              isMain: !parentId
            },
            dynamicModelMap
          );
          if (steps.length > 0) {
            const sum = summarizeSessionSteps(steps);
            cached = {
              stepCount,
              lastModifiedMs,
              ...sum
            };
            this.cache.sessions[id] = cached;
            cacheDirty = true;
          }
        }
      }
      const rec = {
        conversationId: id,
        title: String(r.title || "").trim() || id.slice(0, 8),
        status: String(r.status || ""),
        workspace: parseWorkspaceName(r.workspace_uris),
        stepCount,
        lastModifiedMs,
        lastUserInputMs,
        subagentCount: 0,
        childIds: [],
        agentName: String(r.agent_name || "").trim(),
        parentConversationId: parentId,
        nestingDepth: Number(r.nesting_depth || 0) || 0,
        totalUncachedInputTokens: cached?.totalUncachedInputTokens ?? 0,
        totalCacheReadTokens: cached?.totalCacheReadTokens ?? 0,
        totalOutputTokens: cached?.totalOutputTokens ?? 0,
        totalThinkingTokens: cached?.totalThinkingTokens ?? 0,
        totalCostUsd: cached?.totalCostUsd ?? null,
        avgTps: cached?.avgTps ?? null,
        avgTtftMs: cached?.avgTtftMs ?? null,
        latestContextTokens: cached?.latestContextTokens ?? 0,
        latestCacheHitPct: cached?.latestCacheHitPct ?? null,
        primaryModelId: cached?.primaryModelId ?? "unknown",
        primaryModelLabel: cached?.primaryModelLabel ?? "Unknown"
      };
      allById.set(id, rec);
      if (parentId) {
        const list = childrenByParent.get(parentId) || [];
        list.push(rec);
        childrenByParent.set(parentId, list);
      }
    }
    if (cacheDirty) this.saveCache();
    const roots = [];
    for (const rec of allById.values()) {
      const children = childrenByParent.get(rec.conversationId) || [];
      rec.childIds = children.map((c) => c.conversationId);
      rec.subagentCount = children.length;
      if (!rec.parentConversationId || !allById.has(rec.parentConversationId)) {
        roots.push(rec);
      }
    }
    roots.sort((a, b) => b.lastModifiedMs - a.lastModifiedMs);
    return { sqliteConnected: true, roots, allById, childrenByParent };
  }
};

// src/core/aggregator.ts
var MAX_SNAPSHOT_STEPS = 300;
var MAX_SNAPSHOT_SESSIONS = 100;
var UsageAggregator = class {
  lsClient;
  ledger;
  safetyScanner;
  brainDir;
  constructor(options = {}) {
    const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join4(homedir4(), ".gemini");
    this.brainDir = options.brainDir || join4(geminiDir, "antigravity", "brain");
    this.lsClient = options.lsClient || new LsClient();
    this.ledger = options.ledger || new SqliteTrajectoryLedger({ brainDir: this.brainDir, dataDir: options.dataDir });
    this.safetyScanner = options.safetyScanner || new SafetyLogScanner();
  }
  async loadAgentSteps(sessionId, agent, dynamicMap, lsConnected) {
    if (lsConnected) {
      try {
        const res = await this.lsClient.getCascadeTrajectory(sessionId);
        const rawSteps = res?.trajectory?.steps;
        if (Array.isArray(rawSteps) && rawSteps.length > 0) {
          return extractTrajectoryStepMetrics(rawSteps, agent, dynamicMap);
        }
      } catch {
      }
    }
    const txPath = join4(this.brainDir, sessionId, ".system_generated", "logs", "transcript.jsonl");
    return readTranscriptSteps(txPath, agent, dynamicMap);
  }
  async getSnapshot(query = {}) {
    const nowMs = Date.now();
    const range = normalizeRange(query.range);
    let lsConnected = false;
    let lsError = null;
    let configs = [];
    let planCredits = null;
    try {
      const userRes = await this.lsClient.getUserStatus();
      lsConnected = true;
      configs = userRes?.userStatus?.cascadeModelConfigData?.clientModelConfigs || [];
      const ps = userRes?.userStatus?.planStatus;
      if (ps) {
        planCredits = {
          planName: String(ps.planInfo?.planName || ""),
          teamsTier: String(ps.planInfo?.teamsTier || ""),
          availablePromptCredits: ps.availablePromptCredits ?? null,
          monthlyPromptCredits: ps.planInfo?.monthlyPromptCredits ?? null,
          availableFlowCredits: ps.availableFlowCredits ?? null,
          monthlyFlowCredits: ps.planInfo?.monthlyFlowCredits ?? null
        };
      }
    } catch (err) {
      lsError = err instanceof Error ? err.message : String(err);
    }
    const dynamicMap = buildDynamicModelMap(configs);
    const quotaPools = buildQuotaPools(configs, nowMs);
    const { sqliteConnected, roots, allById, childrenByParent } = this.ledger.listSessions(dynamicMap);
    const requestedId = String(query.conversationId || "").trim();
    const selectedRoot = requestedId && (allById.get(requestedId) || roots.find((r) => r.conversationId === requestedId)) || roots.find((r) => r.status.includes("RUNNING")) || roots[0] || null;
    const agents = [];
    const allSteps = [];
    let activeSession = selectedRoot ? { ...selectedRoot } : null;
    if (selectedRoot) {
      const mainAgent = {
        id: selectedRoot.conversationId,
        name: selectedRoot.agentName || "Main Agent",
        role: "coordinator",
        isMain: true
      };
      agents.push(mainAgent);
      const children = childrenByParent.get(selectedRoot.conversationId) || [];
      const loadTargets = [
        { id: selectedRoot.conversationId, agent: mainAgent }
      ];
      for (const ch of children) {
        const desc = {
          id: ch.conversationId,
          name: ch.agentName || ch.title || ch.conversationId.slice(0, 8),
          role: ch.agentName || "subagent",
          isMain: false
        };
        agents.push(desc);
        loadTargets.push({ id: ch.conversationId, agent: desc });
      }
      const loadedLists = await Promise.all(
        loadTargets.map((t) => this.loadAgentSteps(t.id, t.agent, dynamicMap, lsConnected))
      );
      for (let idx = 0; idx < loadTargets.length; idx++) {
        const targetSteps = loadedLists[idx];
        allSteps.push(...targetSteps);
        if (targetSteps.length > 0) {
          const sum = summarizeSessionSteps(targetSteps);
          const rec = allById.get(loadTargets[idx].id);
          this.ledger.updateCachedMetrics(loadTargets[idx].id, {
            stepCount: rec?.stepCount ?? targetSteps.length,
            lastModifiedMs: rec?.lastModifiedMs ?? nowMs,
            ...sum
          });
        }
      }
      this.ledger.saveCache();
      allSteps.sort((a, b) => a.createdAtMs - b.createdAtMs || a.stepIndex - b.stepIndex);
      if (allSteps.length > 0) {
        activeSession = {
          ...selectedRoot,
          ...summarizeSessionSteps(allSteps)
        };
      }
    }
    const agentFilter = String(query.agentFilter || "").trim();
    const filteredSteps = agentFilter ? allSteps.filter((s) => s.agentId === agentFilter) : allSteps;
    const totalStepsCount = filteredSteps.length;
    const cappedSteps = filteredSteps.length > MAX_SNAPSHOT_STEPS ? filteredSteps.slice(filteredSteps.length - MAX_SNAPSHOT_STEPS) : filteredSteps;
    return {
      generatedAtMs: nowMs,
      lsConnected,
      lsError,
      sqliteConnected,
      selectedConversationId: selectedRoot?.conversationId ?? null,
      activeSession,
      agents,
      steps: cappedSteps,
      totalStepsCount,
      sessions: roots.slice(0, MAX_SNAPSHOT_SESSIONS),
      quotaPools,
      planCredits,
      analytics: buildAnalyticsSummary(roots, allById, range, nowMs),
      safety: this.safetyScanner.scan()
    };
  }
};

// src/server/mcp-stdio.ts
import { existsSync as existsSync5, readFileSync as readFileSync4 } from "node:fs";
import { dirname as dirname2, join as join5 } from "node:path";
import { fileURLToPath } from "node:url";

// src/server/tool-defs.ts
var APP_RESOURCE_URI = "ui://agy-usage-monitor/app.html";
var APP_MIME_TYPE = "text/html;profile=mcp-app";
function getToolDefinitions() {
  return [
    {
      name: "open_usage_monitor",
      title: "Usage Monitor",
      description: "Open the read-only Antigravity Usage & Speed Monitor UI (live TPS, TTFT, context breakdown, quota pacing, subagent steps, analytics, and safety monitor).",
      inputSchema: {
        type: "object",
        properties: {
          conversationId: { type: "string", description: "Optional conversation UUID to inspect." },
          range: {
            type: "string",
            enum: ["1d", "7d", "14d", "30d", "all"],
            description: "Optional analytics time range."
          },
          tab: {
            type: "string",
            enum: ["overview", "steps", "analytics", "safety"],
            description: "Optional initial UI tab."
          }
        },
        additionalProperties: false
      },
      _meta: {
        ui: {
          resourceUri: APP_RESOURCE_URI,
          visibility: ["model", "app"]
        },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "Usage Monitor" },
            { type: "global", title: "Usage Monitor" }
          ]
        }
      }
    },
    {
      name: "app_get_snapshot",
      title: "Get Usage Snapshot",
      description: "App-only polling endpoint returning the latest read-only telemetry snapshot.",
      inputSchema: {
        type: "object",
        properties: {
          conversationId: { type: "string" },
          range: { type: "string", enum: ["1d", "7d", "14d", "30d", "all"] },
          agentFilter: { type: "string" }
        },
        additionalProperties: false
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    {
      name: "app_export_markdown",
      title: "Export Usage Markdown",
      description: "App-only endpoint returning a sanitized Markdown summary of the selected session.",
      inputSchema: {
        type: "object",
        properties: {
          conversationId: { type: "string" },
          range: { type: "string", enum: ["1d", "7d", "14d", "30d", "all"] },
          agentFilter: { type: "string" }
        },
        additionalProperties: false
      },
      _meta: { ui: { visibility: ["app"] } }
    }
  ];
}
function formatToolSummaryText(snapshot) {
  const s = snapshot.activeSession;
  const quotaStr = snapshot.quotaPools.length > 0 ? snapshot.quotaPools.map((q) => `${q.label}: ${q.remainingPct}%`).join(", ") : "Unavailable";
  if (!s) {
    return `AGY Usage Monitor ready. LS=${snapshot.lsConnected ? "connected" : "offline"}, Quotas=[${quotaStr}]`;
  }
  const tps = s.avgTps !== null ? `${s.avgTps.toFixed(1)} tok/s` : "N/A";
  const ttft = s.avgTtftMs !== null ? `${Math.round(s.avgTtftMs)}ms` : "N/A";
  const cache = s.latestCacheHitPct !== null ? `${s.latestCacheHitPct.toFixed(1)}%` : "N/A";
  const cost = s.totalCostUsd !== null ? `$${s.totalCostUsd.toFixed(4)}` : "N/A";
  return `Session "${s.title}" (${s.primaryModelLabel}): Speed=${tps}, TTFT=${ttft}, Context=${s.latestContextTokens} (Cache ${cache}), Cost=${cost}. Quotas=[${quotaStr}]`;
}

// src/server/mcp-stdio.ts
function defaultAppHtmlPath() {
  const envPath = String(process.env.AGY_USAGE_MONITOR_APP_HTML || "").trim();
  if (envPath) return envPath;
  const here = dirname2(fileURLToPath(import.meta.url));
  const distSibling = join5(here, "app.html");
  if (existsSync5(distSibling)) return distSibling;
  return join5(here, "..", "..", "dist", "app.html");
}
var McpStdioServer = class {
  deps;
  constructor(deps) {
    this.deps = deps;
  }
  readAppHtml() {
    const htmlPath = this.deps.appHtmlPath || defaultAppHtmlPath();
    if (!existsSync5(htmlPath)) {
      return "<!doctype html><html><body><p>AGY Usage Monitor bundle not built. Run npm run build.</p></body></html>";
    }
    return readFileSync4(htmlPath, "utf8");
  }
  async handleRequest(req) {
    const method = String(req.method || "");
    const id = req.id;
    const isNotification = id === void 0 || id === null;
    if (method === "notifications/initialized" || method.startsWith("notifications/")) {
      return null;
    }
    const ok = (result) => ({ jsonrpc: "2.0", id, result });
    const err = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
    if (isNotification) return null;
    try {
      if (method === "initialize") {
        const clientProto = typeof req.params?.protocolVersion === "string" && req.params.protocolVersion ? req.params.protocolVersion : "2025-03-26";
        return ok({
          protocolVersion: clientProto,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false }
          },
          serverInfo: { name: "agy-usage-monitor", version: "0.1.0" }
        });
      }
      if (method === "ping") return ok({});
      if (method === "tools/list") return ok({ tools: getToolDefinitions() });
      if (method === "resources/list") {
        return ok({
          resources: [
            {
              uri: APP_RESOURCE_URI,
              name: "AGY Usage Monitor UI",
              description: "Interactive read-only telemetry dashboard for Antigravity.",
              mimeType: APP_MIME_TYPE,
              _meta: { ui: { prefersBorder: false } }
            }
          ]
        });
      }
      if (method === "resources/read") {
        const uri = String(req.params?.uri || "");
        if (uri !== APP_RESOURCE_URI) return err(-32002, `Unknown resource URI: ${uri}`);
        return ok({
          contents: [
            {
              uri: APP_RESOURCE_URI,
              mimeType: APP_MIME_TYPE,
              text: this.readAppHtml(),
              _meta: { ui: { prefersBorder: false } }
            }
          ]
        });
      }
      if (method === "tools/call") {
        const name = String(req.params?.name || "");
        const args = req.params?.arguments || {};
        if (name === "open_usage_monitor") {
          const snapshot = await this.deps.getSnapshot({
            conversationId: args.conversationId,
            range: args.range
          });
          return ok({
            content: [{ type: "text", text: formatToolSummaryText(snapshot) }],
            structuredContent: { ...snapshot, initialTab: args.tab || "overview" }
          });
        }
        if (name === "app_get_snapshot") {
          const snapshot = await this.deps.getSnapshot({
            conversationId: args.conversationId,
            range: args.range,
            agentFilter: args.agentFilter
          });
          return ok({ content: [{ type: "text", text: "ok" }], structuredContent: snapshot });
        }
        if (name === "app_export_markdown") {
          const markdown = await this.deps.exportMarkdown({
            conversationId: args.conversationId,
            range: args.range,
            agentFilter: args.agentFilter
          });
          return ok({ content: [{ type: "text", text: markdown }], structuredContent: { markdown } });
        }
        return err(-32601, `Unknown tool: ${name}`);
      }
      return err(-32601, `Method not found: ${method}`);
    } catch (e) {
      return err(-32603, e instanceof Error ? e.message : String(e));
    }
  }
  attach(input, output) {
    let buffer = "";
    let chain = Promise.resolve();
    const processLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      chain = chain.then(async () => {
        try {
          const msg = JSON.parse(trimmed);
          const reply = await this.handleRequest(msg);
          if (reply) output.write(`${JSON.stringify(reply)}
`);
        } catch (parseErr) {
          process.stderr.write(
            `[agy-usage-monitor] invalid JSON-RPC message: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}
`
          );
        }
      });
    };
    input.setEncoding?.("utf8");
    input.on("data", (chunk) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) processLine(line);
    });
    input.on("end", () => {
      if (buffer.trim()) {
        processLine(buffer);
        buffer = "";
      }
    });
  }
};

// src/server/index.ts
var aggregator = new UsageAggregator();
var server = new McpStdioServer({
  getSnapshot: (query) => aggregator.getSnapshot(query),
  exportMarkdown: async (query) => {
    const snap = await aggregator.getSnapshot(query);
    return exportSessionMarkdown(snap);
  }
});
server.attach(process.stdin, process.stdout);

// src/core/aggregator.ts
import { homedir as homedir5 } from "node:os";
import { join as join5 } from "node:path";

// src/ui/format.ts
function fmtDurationSec(sec) {
  if (sec === null || sec === void 0 || !Number.isFinite(sec)) return "\u2014";
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const d = Math.floor(s / 86400);
  const h = Math.floor(s % 86400 / 3600);
  const m = Math.floor(s % 3600 / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
function formatQuotaHeadline(pools, preferredModelId) {
  const lower = String(preferredModelId || "").toLowerCase();
  const wantsClaude = lower.includes("claude") || lower.includes("opus") || lower.includes("sonnet") || lower.includes("gpt");
  const target = (wantsClaude ? pools.find((p) => p.poolId === "claude-gpt") : pools.find((p) => p.poolId === "gemini-4")) || pools.find((p) => p.fiveHour || p.weekly) || pools[0];
  if (!target) {
    return { text: "", poolLabel: "LS offline", fiveHourLabel: "5h", fiveHourPct: null, weeklyPct: null };
  }
  const fiveHourPct = target.fiveHour && !target.fiveHour.disabled ? Math.round(target.fiveHour.remainingPct) : null;
  const fiveHourLabel = target.fiveHour && !target.fiveHour.disabled && target.fiveHour.resetInSeconds !== null ? fmtDurationSec(target.fiveHour.resetInSeconds) : "5h";
  const weeklyPct = target.weekly && !target.weekly.disabled ? Math.round(target.weekly.remainingPct) : null;
  const parts = [];
  if (fiveHourPct !== null) parts.push(`${fiveHourLabel} ${fiveHourPct}%`);
  if (weeklyPct !== null) parts.push(`Wk ${weeklyPct}%`);
  if (parts.length === 0 && target.buckets.length === 0) {
    parts.push(`${Math.round(target.remainingPct)}%`);
  }
  return {
    text: parts.join(" \xB7 "),
    poolLabel: target.label,
    fiveHourLabel,
    fiveHourPct,
    weeklyPct
  };
}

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
  let cacheSavingsUsd = 0;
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
    let sessSaved = 0;
    for (const m of members) {
      sessUncached += m.totalUncachedInputTokens;
      sessCached += m.totalCacheReadTokens;
      sessOut += m.totalOutputTokens;
      sessCost += m.totalCostUsd ?? 0;
      sessSaved += m.totalCacheSavedUsd ?? 0;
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
    cacheSavingsUsd += sessSaved;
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
    const savedSuffix = s.totalCacheSavedUsd && s.totalCacheSavedUsd > 0 ? ` (saved $${s.totalCacheSavedUsd.toFixed(2)} via cache)` : "";
    lines.push(`- Estimated Cost: ${s.totalCostUsd !== null ? `$${s.totalCostUsd.toFixed(4)}` : "Unknown pricing"}${savedSuffix}`);
    lines.push("");
  }
  if (snapshot.quotaPools.length > 0) {
    lines.push("## Quota Pools");
    for (const q of snapshot.quotaPools) {
      const parts = [];
      if (q.fiveHour) {
        if (q.fiveHour.disabled) {
          parts.push("5h paused (weekly exhausted)");
        } else {
          const winLbl = q.fiveHour.resetInSeconds !== null ? fmtDurationSec(q.fiveHour.resetInSeconds) : "5h";
          parts.push(`${winLbl} ${q.fiveHour.remainingPct}%`);
        }
      }
      if (q.weekly) {
        parts.push(`Weekly ${q.weekly.remainingPct}%`);
      }
      if (parts.length === 0) {
        parts.push(`${q.remainingPct}% remaining`);
      }
      lines.push(`- **${q.label}**: ${parts.join(" | ")}`);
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
  async retrieveUserQuotaSummary() {
    return this.callRpc("RetrieveUserQuotaSummary", {});
  }
  async getCascadeTrajectory(cascadeId) {
    return this.callRpc("GetCascadeTrajectory", { cascadeId });
  }
};

// src/core/pricing.ts
import { existsSync as existsSync2, readFileSync as readFileSync2, statSync as statSync2 } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { join as join2 } from "node:path";
var DEFAULT_MODEL_PRICING_TABLE = {
  "gemini-4-carbon": { input: 4, cacheRead: 0.4, output: 20, family: "gemini", label: "Gemini 4 Carbon" },
  "gemini-4-neon": { input: 3, cacheRead: 0.3, output: 15, family: "gemini", label: "Gemini 4 Neon" },
  "gemini-4-hydrogen": { input: 1.5, cacheRead: 0.15, output: 7.5, family: "gemini", label: "Gemini 4 Hydrogen" },
  "gemini-4-argon": { input: 1.5, cacheRead: 0.15, output: 7.5, family: "gemini", label: "Gemini 4 Argon" },
  "gemini-3.8-flash": { input: 0.3, cacheRead: 0.03, output: 2.5, family: "gemini", label: "Gemini 3.8 Flash" },
  "gemini-flash-worker": { input: 0.15, cacheRead: 0.015, output: 0.6, family: "gemini", label: "Gemini Flash Worker" },
  "gemini-pro-orchestrator-carbon": { input: 4, cacheRead: 0.4, output: 20, family: "gemini", label: "Orchestrator (Carbon)" },
  "gemini-pro-orchestrator": { input: 3, cacheRead: 0.3, output: 15, family: "gemini", label: "Orchestrator" },
  "claude-opus-5-5": { input: 15, cacheRead: 1.5, output: 75, family: "claude", label: "Claude Opus 5.5" },
  "claude-sonnet-5-5": { input: 3, cacheRead: 0.3, output: 15, family: "claude", label: "Claude Sonnet 5.5" },
  "claude-opus-4-5": { input: 15, cacheRead: 1.5, output: 75, family: "claude", label: "Claude Opus 4.5" },
  "claude-sonnet-4-5": { input: 3, cacheRead: 0.3, output: 15, family: "claude", label: "Claude Sonnet 4.5" },
  "gpt-5": { input: 2.5, cacheRead: 0.25, output: 10, family: "gpt", label: "GPT-5" }
};
var DEFAULT_PREFIXES = Object.keys(DEFAULT_MODEL_PRICING_TABLE).sort((a, b) => b.length - a.length);
var cachedOverrides = null;
function defaultPricingOverridePath() {
  const envFile = String(process.env.AGY_USAGE_MONITOR_PRICING_FILE || "").trim();
  if (envFile) return envFile;
  const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join2(homedir2(), ".gemini");
  const dataDir = process.env.AGY_USAGE_MONITOR_DATA_DIR || join2(geminiDir, "antigravity", "plugin_data", "agy-usage-monitor");
  return join2(dataDir, "pricing.json");
}
function normalizeOverrideEntry(id, val) {
  if (!val || typeof val !== "object") return null;
  const v = val;
  if (!Number.isFinite(v.input) || !Number.isFinite(v.cacheRead) || !Number.isFinite(v.output)) return null;
  const fam = v.family === "claude" || v.family === "gpt" || v.family === "gemini" ? v.family : detectFamily(id);
  const safeFamily = fam === "unknown" ? "gemini" : fam;
  return {
    input: Math.max(0, Number(v.input)),
    cacheRead: Math.max(0, Number(v.cacheRead)),
    output: Math.max(0, Number(v.output)),
    family: safeFamily,
    label: typeof v.label === "string" && v.label.trim() ? v.label.trim() : id
  };
}
function loadPricingOverrides(customFilePath) {
  const filePath = customFilePath || defaultPricingOverridePath();
  if (!filePath || !existsSync2(filePath)) return {};
  try {
    const mtimeMs = statSync2(filePath).mtimeMs;
    if (cachedOverrides && cachedOverrides.path === filePath && cachedOverrides.mtimeMs === mtimeMs) {
      return cachedOverrides.table;
    }
    const parsed = JSON.parse(readFileSync2(filePath, "utf8"));
    const rawMap = parsed?.models && typeof parsed.models === "object" ? parsed.models : parsed;
    const out = {};
    for (const [k, v] of Object.entries(rawMap || {})) {
      const key = k.trim().toLowerCase().replace(/^models\//, "");
      const normalized = key ? normalizeOverrideEntry(key, v) : null;
      if (normalized) out[key] = normalized;
    }
    cachedOverrides = { path: filePath, mtimeMs, table: out };
    return out;
  } catch {
    return {};
  }
}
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
  const label = customLabel && customLabel.trim() ? customLabel.trim() : clean || "Unknown";
  return { rawModel: clean, modelId: clean || "unknown", label, family: detectFamily(clean.toLowerCase()) };
}
function extractEffortSuffix(normalized) {
  if (/(?:^|[-_])xhigh$/.test(normalized)) return " (XHigh)";
  if (/(?:^|[-_])high$/.test(normalized)) return " (High)";
  if (/(?:^|[-_])medium$/.test(normalized)) return " (Medium)";
  if (/(?:^|[-_])low$/.test(normalized)) return " (Low)";
  return "";
}
function matchTableRate(normalized, table, prefixes) {
  if (table[normalized]) return table[normalized];
  for (const prefix of prefixes) {
    if (normalized === prefix || normalized.startsWith(`${prefix}-`) || normalized.startsWith(`${prefix}_`)) {
      return table[prefix];
    }
  }
  return null;
}
function resolveModelIdentity(rawModel, dynamicMap) {
  const raw = String(rawModel || "").trim();
  if (!raw) return { rawModel: "", modelId: "unknown", label: "Unknown", family: "unknown" };
  const hit = dynamicMap?.get(raw);
  if (hit) return hit;
  const normalized = raw.toLowerCase().replace(/^models\//, "");
  if (dynamicMap?.has(normalized)) return dynamicMap.get(normalized);
  const overrides = loadPricingOverrides();
  const overrideRate = matchTableRate(normalized, overrides, Object.keys(overrides).sort((a, b) => b.length - a.length));
  if (overrideRate) {
    return { rawModel: raw, modelId: normalized, label: `${overrideRate.label}${extractEffortSuffix(normalized)}`, family: overrideRate.family };
  }
  const defaultRate = matchTableRate(normalized, DEFAULT_MODEL_PRICING_TABLE, DEFAULT_PREFIXES);
  if (defaultRate) {
    return { rawModel: raw, modelId: normalized, label: `${defaultRate.label}${extractEffortSuffix(normalized)}`, family: defaultRate.family };
  }
  return classifyModelId(raw);
}
function findModelPricing(modelId) {
  const normalized = String(modelId || "").trim().toLowerCase().replace(/^models\//, "");
  if (!normalized) return null;
  const overrides = loadPricingOverrides();
  const hit = matchTableRate(normalized, overrides, Object.keys(overrides).sort((a, b) => b.length - a.length));
  if (hit) return hit;
  return matchTableRate(normalized, DEFAULT_MODEL_PRICING_TABLE, DEFAULT_PREFIXES);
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
  const cacheSavedUsd = Math.max(0, cached / 1e6 * rate.input - cacheReadUsd);
  return { totalUsd: inputUsd + cacheReadUsd + outputUsd, inputUsd, cacheReadUsd, outputUsd, cacheSavedUsd };
}

// src/core/quota-pools.ts
var FIVE_HOURS_SEC = 5 * 3600;
var SEVEN_DAYS_SEC = 7 * 24 * 3600;
function classifyPool(modelIdOrGroup, label, resetInSeconds) {
  const id = `${modelIdOrGroup} ${label}`.toLowerCase();
  if (id.includes("gemini") || id.includes("orchestrator")) {
    if (resetInSeconds !== null && resetInSeconds > FIVE_HOURS_SEC) {
      return { poolId: "gemini-4-weekly", label: "Gemini 4 (Weekly)" };
    }
    return { poolId: "gemini-4", label: "Gemini 4" };
  }
  if (id.includes("claude") || id.includes("gpt") || id.includes("opus") || id.includes("sonnet") || id.includes("3p")) {
    return { poolId: "claude-gpt", label: "Claude & GPT" };
  }
  const fallback = label.split(/\s+\(/)[0]?.trim() || modelIdOrGroup || "Other";
  return { poolId: fallback.toLowerCase().replace(/[^a-z0-9]+/g, "-"), label: fallback };
}
function clampPct(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}
function buildWindowBucket(params) {
  const windowDurationSec = params.window === "weekly" ? SEVEN_DAYS_SEC : FIVE_HOURS_SEC;
  const expectedRemainingPct = !params.disabled && params.resetInSeconds !== null ? Number(clampPct(params.resetInSeconds / windowDurationSec * 100).toFixed(1)) : null;
  const remainingRounded = Number(clampPct(params.remainingPct).toFixed(1));
  const paceDeltaPct = !params.disabled && expectedRemainingPct !== null ? Number((remainingRounded - expectedRemainingPct).toFixed(1)) : null;
  return {
    bucketId: params.bucketId,
    window: params.window,
    label: params.window === "weekly" ? "Weekly" : "5-Hour",
    remainingPct: remainingRounded,
    disabled: params.disabled,
    description: params.description,
    resetTimeIso: params.resetTimeIso,
    resetInSeconds: params.resetInSeconds,
    windowDurationSec,
    expectedRemainingPct,
    paceDeltaPct
  };
}
function parseSummaryBucket(raw, nowMs) {
  const bucketId = String(raw?.bucketId || "").trim() || "unknown";
  const disabled = raw?.disabled === true;
  const resetTimeIso = typeof raw?.resetTime === "string" && raw.resetTime.trim() ? raw.resetTime.trim() : null;
  const resetMs = resetTimeIso ? Date.parse(resetTimeIso) : NaN;
  const resetInSeconds = Number.isFinite(resetMs) && resetMs > 0 ? Math.max(0, Math.round((resetMs - nowMs) / 1e3)) : null;
  let remainingFraction = null;
  if (typeof raw?.remainingFraction === "number" && Number.isFinite(raw.remainingFraction)) {
    remainingFraction = raw.remainingFraction;
  } else if (!disabled && Number.isFinite(resetMs) && resetMs > nowMs) {
    remainingFraction = 0;
  } else if (disabled) {
    remainingFraction = 1;
  }
  if (remainingFraction === null) return null;
  const rawWin = String(raw?.window || "").toLowerCase();
  const isWeekly = rawWin.includes("week") || bucketId.toLowerCase().includes("weekly") || resetInSeconds !== null && resetInSeconds > FIVE_HOURS_SEC;
  return buildWindowBucket({
    bucketId,
    window: isWeekly ? "weekly" : "5h",
    remainingPct: remainingFraction * 100,
    disabled,
    description: String(raw?.description || "").trim(),
    resetTimeIso,
    resetInSeconds
  });
}
function parseGroupModels(description) {
  const clean = String(description || "").replace(/^Models within this group:\s*/i, "").trim();
  if (!clean) return [];
  return clean.split(",").map((s) => s.trim()).filter(Boolean);
}
function buildQuotaPoolsFromSummary(rawSummary, nowMs = Date.now()) {
  const groups = rawSummary?.response?.groups;
  if (!Array.isArray(groups) || groups.length === 0) return [];
  const out = [];
  for (const grp of groups) {
    const rawName = String(grp?.displayName || "").trim();
    const rawBuckets = Array.isArray(grp?.buckets) ? grp.buckets : [];
    const parsedBuckets = rawBuckets.map((b) => parseSummaryBucket(b, nowMs)).filter((b) => b !== null);
    if (parsedBuckets.length === 0) continue;
    const fiveHour = parsedBuckets.find((b) => b.window === "5h") || null;
    const weekly = parsedBuckets.find((b) => b.window === "weekly") || null;
    const ordered = [fiveHour, weekly].filter((b) => b !== null);
    const active = ordered.filter((b) => !b.disabled);
    const tightest = (active.length > 0 ? active : ordered).slice().sort((a, b) => a.remainingPct - b.remainingPct)[0];
    const { poolId, label } = classifyPool(rawName, rawName, null);
    out.push({
      poolId,
      label,
      remainingPct: tightest.remainingPct,
      resetTimeIso: tightest.resetTimeIso,
      resetInSeconds: tightest.resetInSeconds,
      windowDurationSec: tightest.windowDurationSec,
      expectedRemainingPct: tightest.expectedRemainingPct,
      paceDeltaPct: tightest.paceDeltaPct,
      fiveHour,
      weekly,
      buckets: ordered,
      models: parseGroupModels(String(grp?.description || ""))
    });
  }
  out.sort((a, b) => a.remainingPct - b.remainingPct || a.label.localeCompare(b.label));
  return out;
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
  const out = [];
  for (const b of buckets.values()) {
    const win = b.resetInSeconds !== null && b.resetInSeconds > FIVE_HOURS_SEC ? "weekly" : "5h";
    const wb = buildWindowBucket({
      bucketId: `${b.poolId}-${win}`,
      window: win,
      remainingPct: b.remainingPct,
      disabled: false,
      description: "",
      resetTimeIso: b.resetTimeIso,
      resetInSeconds: b.resetInSeconds
    });
    out.push({
      poolId: b.poolId,
      label: b.label,
      remainingPct: wb.remainingPct,
      resetTimeIso: wb.resetTimeIso,
      resetInSeconds: wb.resetInSeconds,
      windowDurationSec: wb.windowDurationSec,
      expectedRemainingPct: wb.expectedRemainingPct,
      paceDeltaPct: wb.paceDeltaPct,
      fiveHour: win === "5h" ? wb : null,
      weekly: win === "weekly" ? wb : null,
      buckets: [wb],
      models: Array.from(b.models)
    });
  }
  out.sort((a, b) => a.remainingPct - b.remainingPct || a.label.localeCompare(b.label));
  return out;
}

// src/core/safety-scanner.ts
import { closeSync, existsSync as existsSync3, fstatSync, openSync, readdirSync as readdirSync2, readSync, statSync as statSync3 } from "node:fs";
import { homedir as homedir3 } from "node:os";
import { join as join3 } from "node:path";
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
function parseGlogTimestampMs(mm, dd, hh, mi, ss, nowMs = Date.now()) {
  const now = new Date(nowMs);
  let yr = now.getFullYear();
  let d = new Date(yr, Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss));
  if (d.getTime() - nowMs > 864e5) {
    d = new Date(yr - 1, Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss));
  }
  return Number.isFinite(d.getTime()) ? d.getTime() : nowMs;
}
function discoverSafetyLogPaths(options = {}) {
  const platform = options.platform ?? process.platform;
  const home = options.homeDir ?? homedir3();
  const env = options.env ?? process.env;
  const sources = [];
  const seen = /* @__PURE__ */ new Set();
  const pushIfExists = (filePath, source) => {
    if (!filePath || seen.has(filePath)) return;
    if (existsSync3(filePath)) {
      seen.add(filePath);
      sources.push({ path: filePath, source });
    }
  };
  if (platform === "darwin") {
    pushIfExists(join3(home, "Library", "Logs", "Antigravity", "language_server.log"), "desktop");
  } else if (platform === "win32") {
    if (env.APPDATA) pushIfExists(join3(env.APPDATA, "Antigravity", "logs", "language_server.log"), "desktop");
    if (env.LOCALAPPDATA) {
      pushIfExists(join3(env.LOCALAPPDATA, "Antigravity", "logs", "language_server.log"), "desktop");
    }
  } else {
    pushIfExists(join3(home, ".config", "Antigravity", "logs", "language_server.log"), "desktop");
  }
  const geminiBase = env.ANTIGRAVITY_GEMINI_DIR || join3(home, ".gemini");
  const cliLogDir = join3(geminiBase, "antigravity", "log");
  if (existsSync3(cliLogDir)) {
    try {
      const cliFiles = readdirSync2(cliLogDir).filter((name) => /^cli-.*\.log$/i.test(name)).map((name) => {
        const full = join3(cliLogDir, name);
        try {
          return { full, mtimeMs: statSync3(full).mtimeMs };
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
  pendingRuns = /* @__PURE__ */ new Map();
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
    if (!existsSync3(src.path)) return;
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
  recordRunAndTrigger(nl, incRun, incTrig) {
    if (incRun) {
      if (nl.includes("flash_lite")) this.state.flashLiteRuns += 1;
      if (nl.includes("severe_internal_risks")) this.state.heavyRiskRuns += 1;
    }
    if (incTrig && nl.includes("severe_internal_risks")) this.state.heavyRiskTriggered += 1;
  }
  processLine(line, source) {
    if (!line.includes("Monitor ") && !line.includes("LLM Monitor ") && !line.includes("429") && !line.includes("RESOURCE_EXHAUSTED")) {
      return;
    }
    if (RATE_429_RE.test(line)) this.state.rateLimit429Count += 1;
    const glog = GLOG_RE.exec(line.trim());
    const msg = glog ? glog[8] : line.trim();
    const tsMs = glog ? parseGlogTimestampMs(glog[2], glog[3], glog[4], glog[5], glog[6]) : Date.now();
    const toolMatch = TOOL_SAFETY_RE.exec(msg);
    if (toolMatch) {
      const triggered = toolMatch[1].toLowerCase() === "true";
      this.state.toolSafetyChecks += 1;
      if (triggered) {
        this.state.toolSafetyTriggered += 1;
        this.pushEvent({ timestampMs: tsMs, source, monitor: "agy_tool_safety", model: "rule", triggered: true, reason: toolMatch[2] || "triggered", durationMs: parseDurationMs(toolMatch[3], toolMatch[4]) });
      }
      return;
    }
    const skipMatch = MONITOR_SKIPPED_RE.exec(msg);
    if (skipMatch) {
      if (skipMatch[1].toLowerCase().includes("flash_lite")) this.state.flashLiteSkipped += 1;
      return;
    }
    const callMatch = LLM_CALLING_RE.exec(msg);
    if (callMatch) {
      const nl = callMatch[1].toLowerCase();
      this.recordRunAndTrigger(nl, true, false);
      this.pendingRuns.set(`${source}:${nl}`, { countedRun: true, countedTrigger: false });
      return;
    }
    const evalMatch = LLM_COMPLETE_RE.exec(msg);
    if (evalMatch) {
      const [name, trigRaw] = [evalMatch[1], evalMatch[2]];
      const nl = name.toLowerCase();
      const key = `${source}:${nl}`;
      const triggered = trigRaw.toLowerCase() === "true";
      const isHeavy = nl.includes("severe_internal_risks");
      const pending = this.pendingRuns.get(key) ?? { countedRun: false, countedTrigger: false };
      this.recordRunAndTrigger(nl, !pending.countedRun, triggered && !pending.countedTrigger);
      pending.countedRun = true;
      if (triggered && isHeavy) pending.countedTrigger = true;
      if (triggered || isHeavy) {
        pending.event = { timestampMs: tsMs, source, monitor: name, model: isHeavy ? "sonar" : "flash_lite", triggered, reason: triggered ? "flagged" : "clear", durationMs: null };
        this.pushEvent(pending.event);
      }
      this.pendingRuns.set(key, pending);
      return;
    }
    const finMatch = MONITOR_FINISHED_RE.exec(msg);
    if (finMatch) {
      const [name, trigRaw] = [finMatch[1], finMatch[2]];
      const nl = name.toLowerCase();
      const key = `${source}:${nl}`;
      const triggered = trigRaw.toLowerCase() === "true";
      const pending = this.pendingRuns.get(key);
      this.pendingRuns.delete(key);
      const durMs = parseDurationMs(finMatch[3], finMatch[4]);
      this.recordRunAndTrigger(nl, !pending?.countedRun, triggered && !pending?.countedTrigger);
      if (pending?.event) {
        if (durMs !== null) pending.event.durationMs = durMs;
      } else if (triggered) {
        this.pushEvent({ timestampMs: tsMs, source, monitor: name, model: nl.includes("severe") ? "sonar" : "monitor", triggered: true, reason: "triggered", durationMs: durMs });
      }
    }
  }
};

// src/core/sqlite-ledger.ts
import { existsSync as existsSync5, mkdirSync, readFileSync as readFileSync3, renameSync, statSync as statSync4, writeFileSync } from "node:fs";
import { homedir as homedir4 } from "node:os";
import { dirname, join as join4 } from "node:path";
import { DatabaseSync } from "node:sqlite";

// src/core/transcript-reader.ts
import { closeSync as closeSync2, existsSync as existsSync4, fstatSync as fstatSync2, openSync as openSync2, readSync as readSync2 } from "node:fs";
import { resolve, sep } from "node:path";
var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;
function isValidConversationId(raw) {
  return typeof raw === "string" && UUID_RE.test(raw.trim());
}
function resolveSafeTranscriptPath(brainDir, conversationId) {
  if (!isValidConversationId(conversationId)) return null;
  const root = resolve(brainDir);
  const full = resolve(root, conversationId.trim(), ".system_generated", "logs", "transcript.jsonl");
  if (!full.startsWith(`${root}${sep}`)) return null;
  return full;
}
function readBoundedTailUtf8(filePath, maxBytes) {
  let fd = null;
  try {
    fd = openSync2(filePath, "r");
    const size = fstatSync2(fd).size;
    if (size <= 0) return "";
    const cap = Math.max(1, maxBytes);
    const start = size > cap ? size - cap : 0;
    const toRead = size - start;
    const buf = Buffer.allocUnsafe(toRead);
    const readBytes = readSync2(fd, buf, 0, toRead, start);
    let text = buf.subarray(0, readBytes).toString("utf8");
    if (start > 0) {
      const nl = text.indexOf("\n");
      if (nl === -1) return "";
      text = text.slice(nl + 1);
    }
    return text;
  } catch {
    return "";
  } finally {
    if (fd !== null) {
      try {
        closeSync2(fd);
      } catch {
      }
    }
  }
}
function readTranscriptSteps(transcriptPath, agent, dynamicModelMap, options = {}) {
  if (!transcriptPath || !existsSync4(transcriptPath)) return [];
  const text = readBoundedTailUtf8(transcriptPath, options.maxBytes ?? MAX_TRANSCRIPT_BYTES);
  if (!text) return [];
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
  let totalCacheSavedUsd = 0;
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
      totalCacheSavedUsd += r.cost.cacheSavedUsd;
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
    totalCacheSavedUsd: hasCost ? totalCacheSavedUsd : null,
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
  lastMemo = null;
  constructor(options = {}) {
    const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join4(homedir4(), ".gemini");
    const agyDir = join4(geminiDir, "antigravity");
    this.dbPath = options.dbPath || join4(agyDir, "conversation_summaries.db");
    this.brainDir = options.brainDir || join4(agyDir, "brain");
    const dataDir = options.dataDir || process.env.AGY_USAGE_MONITOR_DATA_DIR || join4(agyDir, "plugin_data", "agy-usage-monitor");
    this.cachePath = join4(dataDir, "ledger-cache.json");
    this.cache = this.loadCache();
  }
  loadCache() {
    try {
      if (existsSync5(this.cachePath)) {
        const parsed = JSON.parse(readFileSync3(this.cachePath, "utf8"));
        if (parsed?.version === 3 && parsed.sessions && typeof parsed.sessions === "object") {
          return parsed;
        }
      }
    } catch {
    }
    return { version: 3, sessions: {} };
  }
  getDbStamp(mapSize) {
    if (!existsSync5(this.dbPath)) return null;
    try {
      const dbMtime = statSync4(this.dbPath).mtimeMs;
      const walPath = `${this.dbPath}-wal`;
      const walMtime = existsSync5(walPath) ? statSync4(walPath).mtimeMs : 0;
      return `${dbMtime}:${walMtime}:${mapSize}`;
    } catch {
      return null;
    }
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
    if (!existsSync5(this.dbPath)) {
      this.lastMemo = null;
      return { sqliteConnected: false, roots: [], allById, childrenByParent };
    }
    const stamp = this.getDbStamp(dynamicModelMap?.size ?? 0);
    if (stamp && this.lastMemo && this.lastMemo.stamp === stamp) {
      return {
        sqliteConnected: true,
        roots: this.lastMemo.roots,
        allById: this.lastMemo.allById,
        childrenByParent: this.lastMemo.childrenByParent
      };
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
        const txPath = resolveSafeTranscriptPath(this.brainDir, id);
        if (txPath && existsSync5(txPath)) {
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
        totalCacheSavedUsd: cached?.totalCacheSavedUsd ?? null,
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
    if (stamp) {
      this.lastMemo = { stamp, roots, allById, childrenByParent };
    }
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
    const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join5(homedir5(), ".gemini");
    this.brainDir = options.brainDir || join5(geminiDir, "antigravity", "brain");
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
    const txPath = resolveSafeTranscriptPath(this.brainDir, sessionId);
    if (!txPath) return [];
    return readTranscriptSteps(txPath, agent, dynamicMap);
  }
  async getSnapshot(query = {}) {
    const nowMs = Date.now();
    const range = normalizeRange(query.range);
    let lsConnected = false;
    let lsError = null;
    let configs = [];
    let planCredits = null;
    let quotaSummary = null;
    const [userResSettled, quotaSummarySettled] = await Promise.allSettled([
      this.lsClient.getUserStatus(),
      this.lsClient.retrieveUserQuotaSummary()
    ]);
    if (userResSettled.status === "fulfilled") {
      const userRes = userResSettled.value;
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
    } else {
      const err = userResSettled.reason;
      lsError = err instanceof Error ? err.message : String(err);
    }
    if (quotaSummarySettled.status === "fulfilled") {
      quotaSummary = quotaSummarySettled.value;
      lsConnected = true;
    }
    const dynamicMap = buildDynamicModelMap(configs);
    const summaryPools = buildQuotaPoolsFromSummary(quotaSummary, nowMs);
    const quotaPools = summaryPools.length > 0 ? summaryPools : buildQuotaPools(configs, nowMs);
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
    }
    const agentFilter = String(query.agentFilter || "").trim();
    const filteredSteps = agentFilter ? allSteps.filter((s) => s.agentId === agentFilter) : allSteps;
    if (selectedRoot) {
      const summarySteps = agentFilter ? filteredSteps : allSteps;
      if (summarySteps.length > 0) {
        activeSession = {
          ...selectedRoot,
          ...summarizeSessionSteps(summarySteps)
        };
      } else if (allSteps.length > 0) {
        activeSession = {
          ...selectedRoot,
          ...summarizeSessionSteps([])
        };
      }
    }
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
import { existsSync as existsSync6, readFileSync as readFileSync4 } from "node:fs";
import { dirname as dirname2, join as join6 } from "node:path";
import { fileURLToPath } from "node:url";

// src/server/tool-defs.ts
var APP_RESOURCE_URI = "ui://agy-usage-monitor/app.html";
var APP_MIME_TYPE = "text/html;profile=mcp-app";
var CONVERSATION_ID_SCHEMA = {
  type: "string",
  pattern: UUID_RE.source,
  description: "Optional conversation UUID to inspect."
};
function formatDynamicMonitorTitle(quotaPools = []) {
  const headline = formatQuotaHeadline(quotaPools);
  return headline.text ? `Usage Monitor \xB7 ${headline.text}` : "Usage Monitor";
}
function getToolDefinitions(dynamicTitle = "Usage Monitor") {
  return [
    {
      name: "open_usage_monitor",
      title: dynamicTitle,
      description: "Open the read-only Antigravity Usage & Speed Monitor UI (live TPS, TTFT, context breakdown, 5h + weekly quota pacing, subagent steps, analytics, and safety monitor).",
      inputSchema: {
        type: "object",
        properties: {
          conversationId: CONVERSATION_ID_SCHEMA,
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
            { type: "aux_pane", title: dynamicTitle },
            { type: "global", title: dynamicTitle }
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
          conversationId: CONVERSATION_ID_SCHEMA,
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
          conversationId: CONVERSATION_ID_SCHEMA,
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
  const quotaStr = snapshot.quotaPools.length > 0 ? snapshot.quotaPools.map((q) => {
    const winParts = [];
    if (q.fiveHour) {
      if (q.fiveHour.disabled) {
        winParts.push("5h paused");
      } else {
        const winLabel = q.fiveHour.resetInSeconds !== null ? fmtDurationSec(q.fiveHour.resetInSeconds) : "5h";
        winParts.push(`${winLabel} ${q.fiveHour.remainingPct}%`);
      }
    }
    if (q.weekly) winParts.push(`Wk ${q.weekly.remainingPct}%`);
    return `${q.label}: ${winParts.length ? winParts.join(" / ") : `${q.remainingPct}%`}`;
  }).join(", ") : "Unavailable";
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
  const distSibling = join6(here, "app.html");
  if (existsSync6(distSibling)) return distSibling;
  return join6(here, "..", "..", "dist", "app.html");
}
var McpStdioServer = class {
  deps;
  lastEmittedTitle = null;
  activeOutput = null;
  constructor(deps) {
    this.deps = deps;
  }
  readAppHtml() {
    const htmlPath = this.deps.appHtmlPath || defaultAppHtmlPath();
    if (!existsSync6(htmlPath)) {
      return "<!doctype html><html><body><p>AGY Usage Monitor bundle not built. Run npm run build.</p></body></html>";
    }
    return readFileSync4(htmlPath, "utf8");
  }
  maybeNotifyTitleChanged(pools) {
    const nextTitle = formatDynamicMonitorTitle(pools);
    if (this.lastEmittedTitle === null) {
      this.lastEmittedTitle = nextTitle;
      return;
    }
    if (nextTitle !== this.lastEmittedTitle) {
      this.lastEmittedTitle = nextTitle;
      if (this.activeOutput) {
        this.activeOutput.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" })}
`);
      }
    }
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
            tools: { listChanged: true },
            resources: { subscribe: false, listChanged: false }
          },
          serverInfo: { name: "agy-usage-monitor", version: "0.1.1" }
        });
      }
      if (method === "ping") return ok({});
      if (method === "tools/list") {
        let dynamicTitle = this.lastEmittedTitle || "Usage Monitor";
        if (this.deps.getQuotaPools) {
          try {
            const pools = await this.deps.getQuotaPools();
            dynamicTitle = formatDynamicMonitorTitle(pools);
          } catch {
          }
        }
        this.lastEmittedTitle = dynamicTitle;
        return ok({ tools: getToolDefinitions(dynamicTitle) });
      }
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
        if (args.conversationId !== void 0 && args.conversationId !== "" && !isValidConversationId(args.conversationId)) {
          return err(-32602, "Invalid conversationId: expected UUID format");
        }
        if (name === "open_usage_monitor") {
          const snapshot = await this.deps.getSnapshot({
            conversationId: args.conversationId,
            range: args.range
          });
          this.maybeNotifyTitleChanged(snapshot.quotaPools);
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
          this.maybeNotifyTitleChanged(snapshot.quotaPools);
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
    this.activeOutput = output;
    let buffer = "";
    const processLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      void (async () => {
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
      })();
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
var quotaLsClient = new LsClient({ timeoutMs: 2e3 });
var cachedPools = { atMs: 0, pools: [] };
async function getQuickQuotaPools() {
  const now = Date.now();
  if (now - cachedPools.atMs < 15e3 && cachedPools.pools.length > 0) {
    return cachedPools.pools;
  }
  try {
    const sum = await quotaLsClient.retrieveUserQuotaSummary();
    const pools = buildQuotaPoolsFromSummary(sum, now);
    if (pools.length > 0) {
      cachedPools = { atMs: now, pools };
      return pools;
    }
  } catch {
  }
  try {
    const us = await quotaLsClient.getUserStatus();
    const configs = us?.userStatus?.cascadeModelConfigData?.clientModelConfigs || [];
    const pools = buildQuotaPools(configs, now);
    cachedPools = { atMs: now, pools };
    return pools;
  } catch {
    return cachedPools.pools;
  }
}
var server = new McpStdioServer({
  getQuotaPools: getQuickQuotaPools,
  getSnapshot: async (query) => {
    const snap = await aggregator.getSnapshot(query);
    if (snap.quotaPools.length > 0) {
      cachedPools = { atMs: snap.generatedAtMs, pools: snap.quotaPools };
    }
    return snap;
  },
  exportMarkdown: async (query) => {
    const snap = await aggregator.getSnapshot(query);
    return exportSessionMarkdown(snap);
  }
});
server.attach(process.stdin, process.stdout);

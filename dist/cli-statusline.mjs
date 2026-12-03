// src/cli/statusline.ts
import { dirname as dirname2, join as join3 } from "node:path";
import { fileURLToPath, pathToFileURL as pathToFileURL2 } from "node:url";

// src/ui/format.ts
function fmtTokens(n) {
  const val = Number(n || 0);
  if (!Number.isFinite(val) || val <= 0) return "0";
  if (val >= 1e6) return `${(val / 1e6).toFixed(2)}M`;
  if (val >= 1e3) return `${(val / 1e3).toFixed(1)}k`;
  return String(Math.round(val));
}
function fmtUsd(n) {
  if (n === null || n === void 0 || !Number.isFinite(n)) return "\u2014";
  if (n === 0) return "$0.00";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}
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

// src/core/pricing.ts
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
var LONG_CONTEXT_THRESHOLD_TOKENS = 2e5;
var DEFAULT_MODEL_PRICING_TABLE = {
  "gemini-4-carbon": {
    input: 4,
    cacheRead: 0.4,
    output: 20,
    family: "gemini",
    label: "Gemini 4 Carbon",
    above200k: { input: 8, cacheRead: 0.8, output: 40 }
  },
  "gemini-4-neon": {
    input: 3,
    cacheRead: 0.3,
    output: 15,
    family: "gemini",
    label: "Gemini 4 Neon",
    above200k: { input: 6, cacheRead: 0.6, output: 30 }
  },
  "gemini-4-hydrogen": {
    input: 1.5,
    cacheRead: 0.15,
    output: 7.5,
    family: "gemini",
    label: "Gemini 4 Hydrogen",
    above200k: { input: 3, cacheRead: 0.3, output: 15 }
  },
  "gemini-4-argon": {
    input: 1.5,
    cacheRead: 0.15,
    output: 7.5,
    family: "gemini",
    label: "Gemini 4 Argon",
    above200k: { input: 3, cacheRead: 0.3, output: 15 }
  },
  "gemini-3.8-flash": { input: 0.3, cacheRead: 0.03, output: 2.5, family: "gemini", label: "Gemini 3.8 Flash" },
  "gemini-flash-worker": { input: 0.15, cacheRead: 0.015, output: 0.6, family: "gemini", label: "Gemini Flash Worker" },
  "gemini-pro-orchestrator-carbon": {
    input: 4,
    cacheRead: 0.4,
    output: 20,
    family: "gemini",
    label: "Orchestrator (Carbon)",
    above200k: { input: 8, cacheRead: 0.8, output: 40 }
  },
  "gemini-pro-orchestrator": {
    input: 3,
    cacheRead: 0.3,
    output: 15,
    family: "gemini",
    label: "Orchestrator",
    above200k: { input: 6, cacheRead: 0.6, output: 30 }
  },
  "claude-opus-5-5": { input: 15, cacheRead: 1.5, output: 75, family: "claude", label: "Claude Opus 5.5" },
  "claude-sonnet-5-5": {
    input: 3,
    cacheRead: 0.3,
    output: 15,
    family: "claude",
    label: "Claude Sonnet 5.5",
    above200k: { input: 6, cacheRead: 0.6, output: 22.5 }
  },
  "claude-opus-4-5": { input: 15, cacheRead: 1.5, output: 75, family: "claude", label: "Claude Opus 4.5" },
  "claude-sonnet-4-5": {
    input: 3,
    cacheRead: 0.3,
    output: 15,
    family: "claude",
    label: "Claude Sonnet 4.5",
    above200k: { input: 6, cacheRead: 0.6, output: 22.5 }
  },
  "gpt-5": { input: 2.5, cacheRead: 0.25, output: 10, family: "gpt", label: "GPT-5" }
};
var DEFAULT_PREFIXES = Object.keys(DEFAULT_MODEL_PRICING_TABLE).sort((a, b) => b.length - a.length);
var cachedOverrides = null;
function defaultPricingOverridePath() {
  const envFile = String(process.env.AGY_USAGE_MONITOR_PRICING_FILE || "").trim();
  if (envFile) return envFile;
  const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), ".gemini");
  const dataDir = process.env.AGY_USAGE_MONITOR_DATA_DIR || join(geminiDir, "antigravity", "plugin_data", "agy-usage-monitor");
  return join(dataDir, "pricing.json");
}
function parseTieredRate(val) {
  if (!val || typeof val !== "object") return void 0;
  const t = val;
  if (!Number.isFinite(t.input) || !Number.isFinite(t.cacheRead) || !Number.isFinite(t.output)) return void 0;
  return {
    input: Math.max(0, Number(t.input)),
    cacheRead: Math.max(0, Number(t.cacheRead)),
    output: Math.max(0, Number(t.output))
  };
}
function normalizeOverrideEntry(id, val) {
  if (!val || typeof val !== "object") return null;
  const v = val;
  if (!Number.isFinite(v.input) || !Number.isFinite(v.cacheRead) || !Number.isFinite(v.output)) return null;
  const fam = v.family === "claude" || v.family === "gpt" || v.family === "gemini" ? v.family : detectFamily(id);
  const safeFamily = fam === "unknown" ? "gemini" : fam;
  const above200k = parseTieredRate(v.above200k);
  return {
    input: Math.max(0, Number(v.input)),
    cacheRead: Math.max(0, Number(v.cacheRead)),
    output: Math.max(0, Number(v.output)),
    family: safeFamily,
    label: typeof v.label === "string" && v.label.trim() ? v.label.trim() : id,
    ...above200k ? { above200k } : {}
  };
}
function loadPricingOverrides(customFilePath) {
  const filePath = customFilePath || defaultPricingOverridePath();
  if (!filePath || !existsSync(filePath)) return {};
  try {
    const mtimeMs = statSync(filePath).mtimeMs;
    if (cachedOverrides && cachedOverrides.path === filePath && cachedOverrides.mtimeMs === mtimeMs) {
      return cachedOverrides.table;
    }
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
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
function resolveEffectiveTierRate(rate, totalContextTokens) {
  if (totalContextTokens > LONG_CONTEXT_THRESHOLD_TOKENS && rate.above200k) {
    return rate.above200k;
  }
  return rate;
}
function estimateStepCostUsd(modelId, uncachedInputTokens, cacheReadTokens, outputTokens) {
  const rate = findModelPricing(modelId);
  if (!rate) return null;
  const uncached = Math.max(0, Number(uncachedInputTokens) || 0);
  const cached = Math.max(0, Number(cacheReadTokens) || 0);
  const out = Math.max(0, Number(outputTokens) || 0);
  const tier = resolveEffectiveTierRate(rate, uncached + cached);
  const inputUsd = uncached / 1e6 * tier.input;
  const cacheReadUsd = cached / 1e6 * tier.cacheRead;
  const outputUsd = out / 1e6 * tier.output;
  const cacheSavedUsd = Math.max(0, cached / 1e6 * tier.input - cacheReadUsd);
  return { totalUsd: inputUsd + cacheReadUsd + outputUsd, inputUsd, cacheReadUsd, outputUsd, cacheSavedUsd };
}
function getModelCacheTtlSeconds(modelId) {
  const lower = String(modelId || "").toLowerCase();
  if (lower.includes("carbon")) return 90;
  if (lower.includes("opus")) return 120;
  if (lower.includes("neon") || lower.includes("hydrogen") || lower.includes("argon") || lower.includes("orchestrator")) return 180;
  return 300;
}
function classifyColdCacheFlag(params) {
  if (params.prevCompacted) return "post_compact_rebuild";
  if (params.prevModelId && params.currModelId && params.prevModelId !== "unknown" && params.currModelId !== "unknown" && params.prevModelId !== params.currModelId) {
    return "model_switch_miss";
  }
  if (params.prevFinishedAtMs > 0 && params.currCreatedAtMs > params.prevFinishedAtMs) {
    if ((params.currCreatedAtMs - params.prevFinishedAtMs) / 1e3 > getModelCacheTtlSeconds(params.currModelId)) return "cache_ttl_expired";
  }
  return null;
}

// src/core/step-metrics.ts
var EDIT_TOOL_NAMES = /* @__PURE__ */ new Set([
  "edit_file",
  "write_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content"
]);
function toLocalDateKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function addTokenSlice(target, row, stepCost) {
  target.uncachedInputTokens += row.uncachedInputTokens;
  target.cacheReadTokens += row.cacheReadTokens;
  target.outputTokens += row.outputTokens;
  target.costUsd += stepCost;
  return target;
}
function summarizeSessionSteps(rows) {
  let totalUncachedInputTokens = 0, totalCacheReadTokens = 0, totalOutputTokens = 0, totalThinkingTokens = 0;
  let totalCostUsd = 0, totalCacheSavedUsd = 0, hasCost = false;
  let weightedTokens = 0, weightedGenSec = 0, ttftSum = 0, ttftCount = 0;
  let firstEditContextTokens = null;
  const modelCounts = /* @__PURE__ */ new Map();
  const byModel = {};
  const byDate = {};
  for (const r of rows) {
    totalUncachedInputTokens += r.uncachedInputTokens;
    totalCacheReadTokens += r.cacheReadTokens;
    totalOutputTokens += r.outputTokens;
    totalThinkingTokens += r.thinkingTokens;
    if (firstEditContextTokens === null && r.toolNames.some((t) => EDIT_TOOL_NAMES.has(t))) {
      firstEditContextTokens = r.contextTokens;
    }
    const stepCost = r.cost?.totalUsd ?? 0;
    if (r.cost) {
      totalCostUsd += stepCost;
      totalCacheSavedUsd += r.cost.cacheSavedUsd;
      hasCost = true;
    }
    const mKey = r.modelId || "unknown";
    const mSlice = byModel[mKey] ?? (byModel[mKey] = {
      modelId: mKey,
      label: r.modelLabel || mKey,
      uncachedInputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      steps: 0
    });
    addTokenSlice(mSlice, r, stepCost).steps += 1;
    if (r.createdAtMs > 0) {
      const dk = toLocalDateKey(r.createdAtMs);
      const dSlice = byDate[dk] ?? (byDate[dk] = {
        dateKey: dk,
        uncachedInputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        costUsd: 0
      });
      addTokenSlice(dSlice, r, stepCost);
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
    primaryModelLabel,
    byModel,
    byDate,
    firstEditContextTokens
  };
}

// src/core/analytics.ts
function rangeCutoffMs(range, nowMs) {
  const days = range === "1d" ? 1 : range === "7d" ? 7 : range === "14d" ? 14 : range === "30d" ? 30 : 0;
  return days > 0 ? nowMs - days * 24 * 3600 * 1e3 : 0;
}
function addRankedRow(map, key, label, tokens, cacheReadTokens, costUsd, count) {
  const prev = map.get(key) ?? { key, label, tokens: 0, cacheReadTokens: 0, costUsd: 0, count: 0 };
  prev.tokens += tokens;
  prev.cacheReadTokens += cacheReadTokens;
  prev.costUsd += costUsd;
  prev.count += count;
  map.set(key, prev);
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
  const minDailyKey = cutoff > 0 ? toLocalDateKey(cutoff) : "";
  const minHeatmapKey = toLocalDateKey(heatmapCutoff);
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
    const sessModels = /* @__PURE__ */ new Map();
    const sessDates = /* @__PURE__ */ new Map();
    for (const m of members) {
      sessUncached += m.totalUncachedInputTokens;
      sessCached += m.totalCacheReadTokens;
      sessOut += m.totalOutputTokens;
      sessCost += m.totalCostUsd ?? 0;
      sessSaved += m.totalCacheSavedUsd ?? 0;
      if (m.byModel && Object.keys(m.byModel).length > 0) {
        for (const s of Object.values(m.byModel)) {
          const prev = sessModels.get(s.modelId) || { label: s.label, tok: 0, cached: 0, cost: 0, steps: 0 };
          prev.tok += s.uncachedInputTokens + s.cacheReadTokens + s.outputTokens;
          prev.cached += s.cacheReadTokens;
          prev.cost += s.costUsd;
          prev.steps += s.steps;
          sessModels.set(s.modelId, prev);
        }
      } else {
        const mTok = m.totalUncachedInputTokens + m.totalCacheReadTokens + m.totalOutputTokens;
        if (mTok > 0) {
          const mk = m.primaryModelId || "unknown";
          const prev = sessModels.get(mk) || { label: m.primaryModelLabel || mk, tok: 0, cached: 0, cost: 0, steps: 0 };
          prev.tok += mTok;
          prev.cached += m.totalCacheReadTokens;
          prev.cost += m.totalCostUsd ?? 0;
          prev.steps += m.stepCount;
          sessModels.set(mk, prev);
        }
      }
      if (m.byDate && Object.keys(m.byDate).length > 0) {
        for (const d of Object.values(m.byDate)) {
          const prev = sessDates.get(d.dateKey) || { uncached: 0, cached: 0, out: 0, cost: 0 };
          prev.uncached += d.uncachedInputTokens;
          prev.cached += d.cacheReadTokens;
          prev.out += d.outputTokens;
          prev.cost += d.costUsd;
          sessDates.set(d.dateKey, prev);
        }
      }
    }
    const sessTok = sessUncached + sessCached + sessOut;
    if (root.lastModifiedMs >= heatmapCutoff && sessTok > 0) {
      if (sessDates.size > 0) {
        for (const [dk, d] of sessDates.entries()) {
          if (dk >= minHeatmapKey) addDailyPoint(heatmapMap, dk, d.uncached, d.cached, d.out, d.cost);
        }
      } else {
        addDailyPoint(heatmapMap, toLocalDateKey(root.lastModifiedMs), sessUncached, sessCached, sessOut, sessCost);
      }
    }
    if (root.lastModifiedMs < cutoff) continue;
    let inUncached = sessUncached;
    let inCached = sessCached;
    let inOut = sessOut;
    let inCost = sessCost;
    if (sessDates.size > 0 && minDailyKey) {
      inUncached = 0;
      inCached = 0;
      inOut = 0;
      inCost = 0;
      for (const [dk, d] of sessDates.entries()) {
        if (dk >= minDailyKey) {
          inUncached += d.uncached;
          inCached += d.cached;
          inOut += d.out;
          inCost += d.cost;
          addDailyPoint(dailyMap, dk, d.uncached, d.cached, d.out, d.cost);
        }
      }
    } else if (root.lastModifiedMs > 0) {
      addDailyPoint(dailyMap, toLocalDateKey(root.lastModifiedMs), sessUncached, sessCached, sessOut, sessCost);
    }
    const inTok = inUncached + inCached + inOut;
    if (sessDates.size > 0 && minDailyKey && inTok <= 0 && sessTok > 0) continue;
    const ratio = sessTok > 0 ? inTok / sessTok : 1;
    sessionCount += 1;
    totalUncachedInputTokens += inUncached;
    totalCacheReadTokens += inCached;
    totalOutputTokens += inOut;
    totalTokens += inTok;
    totalCostUsd += inCost;
    cacheSavingsUsd += sessSaved * ratio;
    if (sessModels.size > 0) {
      for (const [mk, mv] of sessModels.entries()) {
        addRankedRow(
          modelMap,
          mk,
          mv.label,
          Math.round(mv.tok * ratio),
          Math.round(mv.cached * ratio),
          mv.cost * ratio,
          1
        );
      }
    } else {
      const mk = root.primaryModelId || "unknown";
      addRankedRow(modelMap, mk, root.primaryModelLabel || mk, inTok, inCached, inCost, 1);
    }
    addRankedRow(workspaceMap, root.workspace || "(no workspace)", root.workspace || "(no workspace)", inTok, inCached, inCost, 1);
    if (inTok > 0) {
      sessionRows.push({
        key: root.conversationId,
        label: root.title,
        tokens: inTok,
        cacheReadTokens: inCached,
        costUsd: inCost,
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

// src/core/sqlite-ledger.ts
import { existsSync as existsSync3, mkdirSync, readFileSync as readFileSync2, renameSync, statSync as statSync2, writeFileSync } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { dirname, join as join2 } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

// src/core/transcript-reader.ts
import { closeSync, existsSync as existsSync2, fstatSync, openSync, readSync } from "node:fs";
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
    fd = openSync(filePath, "r");
    const size = fstatSync(fd).size;
    if (size <= 0) return "";
    const cap = Math.max(1, maxBytes);
    const start = size > cap ? size - cap : 0;
    const toRead = size - start;
    const buf = Buffer.allocUnsafe(toRead);
    const readBytes = readSync(fd, buf, 0, toRead, start);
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
        closeSync(fd);
      } catch {
      }
    }
  }
}
function readTranscriptSteps(transcriptPath, agent, dynamicModelMap, options = {}) {
  if (!transcriptPath || !existsSync2(transcriptPath)) return [];
  const text = readBoundedTailUtf8(transcriptPath, options.maxBytes ?? MAX_TRANSCRIPT_BYTES);
  if (!text) return [];
  const rows = [];
  let prevContextTokens = 0;
  let prevCreatedAtMs = 0;
  let prevModelId = "";
  let prevCompacted = false;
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
    const isCompacted = prevContextTokens >= 8e4 && contextTokens <= prevContextTokens * 0.55;
    const anomalies = [];
    if (contextTokens >= 2e4 && cacheHitPct < 20) {
      anomalies.push("low_cache");
      const coldCause = classifyColdCacheFlag({
        prevFinishedAtMs: prevCreatedAtMs,
        currCreatedAtMs: createdAtMs,
        prevModelId,
        currModelId: identity.modelId,
        prevCompacted
      });
      if (coldCause) anomalies.push(coldCause);
    }
    if (contextTokens >= 15e4) anomalies.push("context_spike");
    if (isCompacted) anomalies.push("compaction");
    prevContextTokens = contextTokens;
    prevCreatedAtMs = createdAtMs;
    prevModelId = identity.modelId;
    prevCompacted = isCompacted;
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
    const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join2(homedir2(), ".gemini");
    const agyDir = join2(geminiDir, "antigravity");
    this.dbPath = options.dbPath || join2(agyDir, "conversation_summaries.db");
    this.brainDir = options.brainDir || join2(agyDir, "brain");
    const dataDir = options.dataDir || process.env.AGY_USAGE_MONITOR_DATA_DIR || join2(agyDir, "plugin_data", "agy-usage-monitor");
    this.cachePath = join2(dataDir, "ledger-cache.json");
    this.cache = this.loadCache();
  }
  loadCache() {
    try {
      if (existsSync3(this.cachePath)) {
        const parsed = JSON.parse(readFileSync2(this.cachePath, "utf8"));
        if (parsed?.version === 4 && parsed.sessions && typeof parsed.sessions === "object") {
          return parsed;
        }
      }
    } catch {
    }
    return { version: 4, sessions: {} };
  }
  getDbStamp(mapSize) {
    if (!existsSync3(this.dbPath)) return null;
    try {
      const dbMtime = statSync2(this.dbPath).mtimeMs;
      const walPath = `${this.dbPath}-wal`;
      const walMtime = existsSync3(walPath) ? statSync2(walPath).mtimeMs : 0;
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
    if (!existsSync3(this.dbPath)) {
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
    const runQuery = (target) => {
      const db = new DatabaseSync(target, { open: true, readOnly: true });
      try {
        db.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 250;");
        return db.prepare(
          `SELECT cs.conversation_id, cs.title, cs.step_count, cs.last_modified_time,
              cs.workspace_uris, cs.status, cs.agent_name, cs.parent_conversation_id,
              cs.nesting_depth, cs.last_user_input_time, cp.parent_id AS mapped_parent_id
            FROM conversation_summaries cs
            LEFT JOIN conversation_parents cp ON cp.conversation_id = cs.conversation_id
            ORDER BY cs.last_modified_time DESC LIMIT 500`
        ).all();
      } finally {
        try {
          db.close();
        } catch {
        }
      }
    };
    let rows = [];
    try {
      try {
        rows = runQuery(this.dbPath);
      } catch {
        rows = runQuery(`${pathToFileURL(this.dbPath).href}?mode=ro&immutable=1`);
      }
    } catch {
      return { sqliteConnected: false, roots: [], allById, childrenByParent };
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
        if (txPath && existsSync3(txPath)) {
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
        primaryModelLabel: cached?.primaryModelLabel ?? "Unknown",
        ...cached?.byModel ? { byModel: cached.byModel } : {},
        ...cached?.byDate ? { byDate: cached.byDate } : {},
        ...cached?.firstEditContextTokens !== void 0 ? { firstEditContextTokens: cached.firstEditContextTokens } : {}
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

// src/cli/audit.ts
function nearestRankPercentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}
function buildAuditReport(options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const ledger = new SqliteTrajectoryLedger({
    dbPath: options.dbPath,
    brainDir: options.brainDir,
    dataDir: options.dataDir
  });
  const { roots, allById } = ledger.listSessions();
  const analytics = buildAnalyticsSummary(roots, allById, "all", nowMs);
  const firstEditSamples = [];
  let coldCachePenaltyUsd = 0;
  for (const rec of allById.values()) {
    if (typeof rec.firstEditContextTokens === "number" && rec.firstEditContextTokens > 0) {
      firstEditSamples.push(rec.firstEditContextTokens);
    }
    if (rec.byModel && Object.keys(rec.byModel).length > 0) {
      for (const m of Object.values(rec.byModel)) {
        const rate = findModelPricing(m.modelId);
        if (rate && m.uncachedInputTokens > 0) {
          const tier = resolveEffectiveTierRate(rate, rec.latestContextTokens);
          coldCachePenaltyUsd += m.uncachedInputTokens / 1e6 * Math.max(0, tier.input - tier.cacheRead);
        }
      }
    } else if (rec.totalUncachedInputTokens > 0) {
      const rate = findModelPricing(rec.primaryModelId);
      if (rate) {
        const tier = resolveEffectiveTierRate(rate, rec.latestContextTokens);
        coldCachePenaltyUsd += rec.totalUncachedInputTokens / 1e6 * Math.max(0, tier.input - tier.cacheRead);
      }
    }
  }
  firstEditSamples.sort((a, b) => a - b);
  return {
    sessionsScanned: analytics.sessionCount,
    totalTokens: analytics.totalTokens,
    overallCacheHitPct: Number(analytics.overallCacheHitPct.toFixed(1)),
    totalCostUsd: analytics.totalCostUsd,
    cacheSavingsUsd: analytics.cacheSavingsUsd,
    coldCachePenaltyUsd: Number(coldCachePenaltyUsd.toFixed(4)),
    firstEditSampleCount: firstEditSamples.length,
    firstEditP50: nearestRankPercentile(firstEditSamples, 0.5),
    firstEditP90: nearestRankPercentile(firstEditSamples, 0.9),
    topModels: analytics.topModels.slice(0, 5).map((m) => ({
      label: m.label,
      tokens: m.tokens,
      costUsd: m.costUsd
    })),
    topSessions: analytics.topSessions.slice(0, 5).map((s) => ({
      title: s.label,
      tokens: s.tokens,
      costUsd: s.costUsd
    }))
  };
}
function formatAuditReportText(r) {
  const lines = [
    "AGY Usage Monitor \u2014 Offline Burn Audit",
    `Sessions: ${r.sessionsScanned} | Tokens: ${fmtTokens(r.totalTokens)} | Cache Hit: ${r.overallCacheHitPct.toFixed(1)}%`,
    `Est. API Cost: ${fmtUsd(r.totalCostUsd)} | Cache Saved: ${fmtUsd(r.cacheSavingsUsd)} | Uncached Overhead: ${fmtUsd(r.coldCachePenaltyUsd)}`,
    `First-Edit Context (${r.firstEditSampleCount} samples): P50=${r.firstEditP50 !== null ? fmtTokens(r.firstEditP50) : "\u2014"} | P90=${r.firstEditP90 !== null ? fmtTokens(r.firstEditP90) : "\u2014"}`
  ];
  if (r.topModels.length > 0) {
    lines.push("Top Models:");
    for (const m of r.topModels) lines.push(`  - ${m.label}: ${fmtTokens(m.tokens)} (${fmtUsd(m.costUsd)})`);
  }
  if (r.topSessions.length > 0) {
    lines.push("Top Sessions:");
    for (const s of r.topSessions) lines.push(`  - ${s.title}: ${fmtTokens(s.tokens)} (${fmtUsd(s.costUsd)})`);
  }
  return lines.join("\n");
}

// src/cli/statusline.ts
var ANSI_RESET = "\x1B[0m";
var ANSI_DIM = "\x1B[38;2;148;163;184m";
var ANSI_GREEN = "\x1B[38;2;52;211;153m";
var ANSI_AMBER = "\x1B[38;2;251;191;36m";
var ANSI_RED = "\x1B[38;2;248;113;113m";
var ANSI_CYAN = "\x1B[38;2;56;189;248m";
function stripAnsi(s) {
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}
function colorForRemainingPct(pct) {
  if (pct <= 15) return ANSI_RED;
  if (pct <= 35) return ANSI_AMBER;
  return ANSI_GREEN;
}
function colorForContextPct(pct) {
  if (pct >= 85) return ANSI_RED;
  if (pct >= 65) return ANSI_AMBER;
  return ANSI_CYAN;
}
function detectQuotaFamily(raw) {
  const s = raw.toLowerCase();
  if (s.includes("claude") || s.includes("opus") || s.includes("sonnet") || s.includes("gpt") || s.includes("3p") || s.startsWith("o1") || s.startsWith("o3")) {
    return "claude-gpt";
  }
  if (s.includes("gemini") || s.includes("orchestrator")) return "gemini";
  return "unknown";
}
function getStatusLineConfigSnippet(scriptPath) {
  const resolved = scriptPath || join3(dirname2(fileURLToPath(import.meta.url)), "cli-statusline.mjs");
  return {
    statusLine: {
      type: "command",
      command: `node "${resolved}"`,
      enabled: true,
      padding: 0,
      stack_with_default: false
    }
  };
}
function pickQuotaBuckets(entries) {
  let min5hPct = null;
  let min5hResetSec = null;
  let minWkPct = null;
  let minWkResetSec = null;
  let minOtherPct = null;
  for (const [key, q] of entries) {
    if (!q || q.disabled || typeof q.remaining_fraction !== "number" || !Number.isFinite(q.remaining_fraction)) continue;
    const pct = Math.round(Math.max(0, Math.min(1, q.remaining_fraction)) * 100);
    const kl = key.toLowerCase();
    const resetSec = typeof q.reset_in_seconds === "number" && Number.isFinite(q.reset_in_seconds) ? q.reset_in_seconds : null;
    if (kl.includes("weekly") || resetSec !== null && resetSec > 18e3) {
      if (minWkPct === null || pct < minWkPct) {
        minWkPct = pct;
        minWkResetSec = resetSec;
      }
    } else if (kl.includes("5h") || resetSec !== null && resetSec <= 18e3) {
      if (min5hPct === null || pct < min5hPct) {
        min5hPct = pct;
        min5hResetSec = resetSec;
      }
    } else if (minOtherPct === null || pct < minOtherPct) {
      minOtherPct = pct;
    }
  }
  return { min5hPct, min5hResetSec, minWkPct, minWkResetSec, minOtherPct };
}
function formatCliStatusLine(payload, options = {}) {
  const preset = options.preset || "balanced";
  const parts = [];
  const state = String(payload.agent_state || "idle").trim();
  const stateColor = state === "error" ? ANSI_RED : state === "working" || state === "tool_use" ? ANSI_CYAN : ANSI_GREEN;
  parts.push(`${stateColor}\u25CF ${state}${ANSI_RESET}`);
  const modelName = payload.model?.display_name || payload.model?.id;
  if (modelName) parts.push(`${ANSI_CYAN}${modelName}${ANSI_RESET}`);
  const ctxPct = payload.context_window?.used_percentage;
  if (typeof ctxPct === "number" && Number.isFinite(ctxPct)) {
    const rounded = Math.round(ctxPct);
    parts.push(`${colorForContextPct(rounded)}ctx ${rounded}%${ANSI_RESET}`);
  }
  if (preset !== "compact" && typeof payload.cache_ttl_remaining_sec === "number" && Number.isFinite(payload.cache_ttl_remaining_sec)) {
    const sec = Math.max(0, Math.round(payload.cache_ttl_remaining_sec));
    const ttlColor = sec === 0 ? ANSI_RED : sec <= 25 ? ANSI_AMBER : ANSI_GREEN;
    parts.push(`${ttlColor}ttl ${fmtDurationSec(sec)}${ANSI_RESET}`);
  }
  if (payload.quota && typeof payload.quota === "object") {
    const allEntries = Object.entries(payload.quota).filter(([, q]) => Boolean(q));
    const activeFam = detectQuotaFamily(`${payload.model?.id || ""} ${payload.model?.display_name || ""}`);
    const matched = activeFam === "unknown" ? [] : allEntries.filter(([k]) => detectQuotaFamily(k) === activeFam);
    const primaryEntries = matched.length > 0 ? matched : allEntries;
    const { min5hPct, min5hResetSec, minWkPct, minWkResetSec, minOtherPct } = pickQuotaBuckets(primaryEntries);
    if (min5hPct !== null) {
      const lbl = min5hResetSec !== null ? fmtDurationSec(min5hResetSec) : "5h";
      parts.push(`${colorForRemainingPct(min5hPct)}${lbl} ${min5hPct}%${ANSI_RESET}`);
    }
    if (minWkPct !== null) {
      const wkLbl = minWkResetSec !== null ? fmtDurationSec(minWkResetSec) : "wk";
      parts.push(`${colorForRemainingPct(minWkPct)}${wkLbl} ${minWkPct}%${ANSI_RESET}`);
    }
    if (min5hPct === null && minWkPct === null && minOtherPct !== null) {
      parts.push(`${colorForRemainingPct(minOtherPct)}quota ${minOtherPct}%${ANSI_RESET}`);
    }
    if (preset === "full" && matched.length > 0) {
      const otherEntries = allEntries.filter(([k]) => detectQuotaFamily(k) !== activeFam);
      const other = pickQuotaBuckets(otherEntries);
      const tightOther = [other.min5hPct, other.minWkPct, other.minOtherPct].filter((v) => v !== null);
      if (tightOther.length > 0) {
        parts.push(`${ANSI_DIM}alt ${Math.min(...tightOther)}%${ANSI_RESET}`);
      }
    }
  }
  const subs = Array.isArray(payload.subagents) ? payload.subagents : [];
  if (preset !== "compact" && subs.length > 0) {
    const running = subs.filter((s) => s?.status === "running").length;
    parts.push(`${ANSI_DIM}agents ${running}/${subs.length}${ANSI_RESET}`);
  }
  const usd = payload.cost?.total_usd;
  if (typeof usd === "number" && Number.isFinite(usd) && usd > 0) {
    parts.push(`${ANSI_DIM}$${usd.toFixed(3)}${ANSI_RESET}`);
  }
  const maxWidth = typeof payload.terminal_width === "number" && payload.terminal_width > 20 ? Math.floor(payload.terminal_width) : 160;
  let out = parts.join(` ${ANSI_DIM}\xB7${ANSI_RESET} `);
  while (stripAnsi(out).length > maxWidth && parts.length > 1) {
    parts.pop();
    out = parts.join(` ${ANSI_DIM}\xB7${ANSI_RESET} `);
  }
  if (stripAnsi(out).length > maxWidth) {
    out = stripAnsi(out).slice(0, Math.max(1, maxWidth - 1)) + "\u2026";
  }
  return out;
}
function readPresetFlag(argv) {
  const idx = argv.indexOf("--preset");
  const val = idx >= 0 ? argv[idx + 1] : "";
  if (val === "compact" || val === "balanced" || val === "full") return val;
  return "balanced";
}
async function runCli() {
  const asJson = process.argv.includes("--json");
  if (process.argv.includes("--print-config")) {
    process.stdout.write(`${JSON.stringify(getStatusLineConfigSnippet(), null, 2)}
`);
    return;
  }
  if (process.argv.includes("--audit")) {
    const report = buildAuditReport();
    process.stdout.write(asJson ? `${JSON.stringify(report, null, 2)}
` : `${formatAuditReportText(report)}
`);
    return;
  }
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  let parsed = {};
  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = {};
    }
  }
  const text = formatCliStatusLine(parsed, { preset: readPresetFlag(process.argv) });
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ text, plain: stripAnsi(text) })}
`);
  } else {
    process.stdout.write(`${text}
`);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL2(process.argv[1]).href) {
  runCli().catch(() => {
    process.stdout.write("\u25CF idle\n");
  });
}
export {
  formatCliStatusLine,
  getStatusLineConfigSnippet
};

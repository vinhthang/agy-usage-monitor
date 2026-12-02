import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AnomalyFlag, ModelIdentity, ModelPricingRate, StepCostBreakdown, TieredRate } from './types.ts';

export interface ClientModelConfigLike {
  label?: string;
  modelId?: string;
  modelOrAlias?: { model?: string; alias?: string };
  quotaInfo?: { remainingFraction?: number; resetTime?: string };
}

/**
 * Effective date for built-in API-equivalent reference list rates (USD per 1M tokens).
 * Source: Cloud/Vertex API reference rates captured 2026-12-01 (10% cache-read tier);
 * see config/pricing.default.json or override via AGY_USAGE_MONITOR_PRICING_FILE.
 * Unknown models strictly return null rather than fabricating $0.00.
 */
export const PRICING_EFFECTIVE_DATE = '2026-12-01';

export const LONG_CONTEXT_THRESHOLD_TOKENS = 200_000;

export const DEFAULT_MODEL_PRICING_TABLE: Record<string, ModelPricingRate> = {
  'gemini-4-carbon': {
    input: 4.0,
    cacheRead: 0.4,
    output: 20.0,
    family: 'gemini',
    label: 'Gemini 4 Carbon',
    above200k: { input: 8.0, cacheRead: 0.8, output: 40.0 },
  },
  'gemini-4-neon': {
    input: 3.0,
    cacheRead: 0.3,
    output: 15.0,
    family: 'gemini',
    label: 'Gemini 4 Neon',
    above200k: { input: 6.0, cacheRead: 0.6, output: 30.0 },
  },
  'gemini-4-hydrogen': {
    input: 1.5,
    cacheRead: 0.15,
    output: 7.5,
    family: 'gemini',
    label: 'Gemini 4 Hydrogen',
    above200k: { input: 3.0, cacheRead: 0.3, output: 15.0 },
  },
  'gemini-4-argon': {
    input: 1.5,
    cacheRead: 0.15,
    output: 7.5,
    family: 'gemini',
    label: 'Gemini 4 Argon',
    above200k: { input: 3.0, cacheRead: 0.3, output: 15.0 },
  },
  'gemini-3.8-flash': { input: 0.3, cacheRead: 0.03, output: 2.5, family: 'gemini', label: 'Gemini 3.8 Flash' },
  'gemini-flash-worker': { input: 0.15, cacheRead: 0.015, output: 0.6, family: 'gemini', label: 'Gemini Flash Worker' },
  'gemini-pro-orchestrator-carbon': {
    input: 4.0,
    cacheRead: 0.4,
    output: 20.0,
    family: 'gemini',
    label: 'Orchestrator (Carbon)',
    above200k: { input: 8.0, cacheRead: 0.8, output: 40.0 },
  },
  'gemini-pro-orchestrator': {
    input: 3.0,
    cacheRead: 0.3,
    output: 15.0,
    family: 'gemini',
    label: 'Orchestrator',
    above200k: { input: 6.0, cacheRead: 0.6, output: 30.0 },
  },
  'claude-opus-5-5': { input: 15.0, cacheRead: 1.5, output: 75.0, family: 'claude', label: 'Claude Opus 5.5' },
  'claude-sonnet-5-5': {
    input: 3.0,
    cacheRead: 0.3,
    output: 15.0,
    family: 'claude',
    label: 'Claude Sonnet 5.5',
    above200k: { input: 6.0, cacheRead: 0.6, output: 22.5 },
  },
  'claude-opus-4-5': { input: 15.0, cacheRead: 1.5, output: 75.0, family: 'claude', label: 'Claude Opus 4.5' },
  'claude-sonnet-4-5': {
    input: 3.0,
    cacheRead: 0.3,
    output: 15.0,
    family: 'claude',
    label: 'Claude Sonnet 4.5',
    above200k: { input: 6.0, cacheRead: 0.6, output: 22.5 },
  },
  'gpt-5': { input: 2.5, cacheRead: 0.25, output: 10.0, family: 'gpt', label: 'GPT-5' },
};

export const MODEL_PRICING_TABLE = DEFAULT_MODEL_PRICING_TABLE;

const DEFAULT_PREFIXES = Object.keys(DEFAULT_MODEL_PRICING_TABLE).sort((a, b) => b.length - a.length);
let cachedOverrides: { path: string; mtimeMs: number; table: Record<string, ModelPricingRate> } | null = null;

function defaultPricingOverridePath(): string {
  const envFile = String(process.env.AGY_USAGE_MONITOR_PRICING_FILE || '').trim();
  if (envFile) return envFile;
  const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
  const dataDir =
    process.env.AGY_USAGE_MONITOR_DATA_DIR || join(geminiDir, 'antigravity', 'plugin_data', 'agy-usage-monitor');
  return join(dataDir, 'pricing.json');
}

function parseTieredRate(val: unknown): TieredRate | undefined {
  if (!val || typeof val !== 'object') return undefined;
  const t = val as Partial<TieredRate>;
  if (!Number.isFinite(t.input) || !Number.isFinite(t.cacheRead) || !Number.isFinite(t.output)) return undefined;
  return {
    input: Math.max(0, Number(t.input)),
    cacheRead: Math.max(0, Number(t.cacheRead)),
    output: Math.max(0, Number(t.output)),
  };
}

function normalizeOverrideEntry(id: string, val: unknown): ModelPricingRate | null {
  if (!val || typeof val !== 'object') return null;
  const v = val as Partial<ModelPricingRate>;
  if (!Number.isFinite(v.input) || !Number.isFinite(v.cacheRead) || !Number.isFinite(v.output)) return null;
  const fam = v.family === 'claude' || v.family === 'gpt' || v.family === 'gemini' ? v.family : detectFamily(id);
  const safeFamily: ModelPricingRate['family'] = fam === 'unknown' ? 'gemini' : fam;
  const above200k = parseTieredRate(v.above200k);
  return {
    input: Math.max(0, Number(v.input)),
    cacheRead: Math.max(0, Number(v.cacheRead)),
    output: Math.max(0, Number(v.output)),
    family: safeFamily,
    label: typeof v.label === 'string' && v.label.trim() ? v.label.trim() : id,
    ...(above200k ? { above200k } : {}),
  };
}

export function loadPricingOverrides(customFilePath?: string): Record<string, ModelPricingRate> {
  const filePath = customFilePath || defaultPricingOverridePath();
  if (!filePath || !existsSync(filePath)) return {};
  try {
    const mtimeMs = statSync(filePath).mtimeMs;
    if (cachedOverrides && cachedOverrides.path === filePath && cachedOverrides.mtimeMs === mtimeMs) {
      return cachedOverrides.table;
    }
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { models?: Record<string, unknown> } & Record<string, unknown>;
    const rawMap = parsed?.models && typeof parsed.models === 'object' ? parsed.models : parsed;
    const out: Record<string, ModelPricingRate> = {};
    for (const [k, v] of Object.entries(rawMap || {})) {
      const key = k.trim().toLowerCase().replace(/^models\//, '');
      const normalized = key ? normalizeOverrideEntry(key, v) : null;
      if (normalized) out[key] = normalized;
    }
    cachedOverrides = { path: filePath, mtimeMs, table: out };
    return out;
  } catch {
    return {};
  }
}

export function buildDynamicModelMap(configs: ClientModelConfigLike[] = []): Map<string, ModelIdentity> {
  const map = new Map<string, ModelIdentity>();
  for (const cfg of configs) {
    const alias = String(cfg?.modelOrAlias?.model || cfg?.modelOrAlias?.alias || '').trim();
    const modelId = String(cfg?.modelId || '').trim();
    const label = String(cfg?.label || modelId || alias).trim();
    if (!alias && !modelId) continue;
    const identity = classifyModelId(modelId || alias, label);
    if (alias) map.set(alias, { ...identity, rawModel: alias });
    if (modelId) map.set(modelId, { ...identity, rawModel: modelId });
  }
  return map;
}

function detectFamily(lowerId: string): ModelIdentity['family'] {
  if (lowerId.includes('gemini') || lowerId.includes('orchestrator')) return 'gemini';
  if (lowerId.includes('claude')) return 'claude';
  if (lowerId.includes('gpt') || lowerId.startsWith('o1') || lowerId.startsWith('o3')) return 'gpt';
  return 'unknown';
}

function classifyModelId(rawOrId: string, customLabel?: string): ModelIdentity {
  const clean = String(rawOrId || '').trim();
  const label = customLabel && customLabel.trim() ? customLabel.trim() : clean || 'Unknown';
  return { rawModel: clean, modelId: clean || 'unknown', label, family: detectFamily(clean.toLowerCase()) };
}

function extractEffortSuffix(normalized: string): string {
  if (/(?:^|[-_])xhigh$/.test(normalized)) return ' (XHigh)';
  if (/(?:^|[-_])high$/.test(normalized)) return ' (High)';
  if (/(?:^|[-_])medium$/.test(normalized)) return ' (Medium)';
  if (/(?:^|[-_])low$/.test(normalized)) return ' (Low)';
  return '';
}

function matchTableRate(normalized: string, table: Record<string, ModelPricingRate>, prefixes: string[]): ModelPricingRate | null {
  if (table[normalized]) return table[normalized];
  for (const prefix of prefixes) {
    if (normalized === prefix || normalized.startsWith(`${prefix}-`) || normalized.startsWith(`${prefix}_`)) {
      return table[prefix];
    }
  }
  return null;
}

export function resolveModelIdentity(rawModel: unknown, dynamicMap?: ReadonlyMap<string, ModelIdentity>): ModelIdentity {
  const raw = String(rawModel || '').trim();
  if (!raw) return { rawModel: '', modelId: 'unknown', label: 'Unknown', family: 'unknown' };
  const hit = dynamicMap?.get(raw);
  if (hit) return hit;

  const normalized = raw.toLowerCase().replace(/^models\//, '');
  if (dynamicMap?.has(normalized)) return dynamicMap.get(normalized)!;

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

export function findModelPricing(modelId: string): ModelPricingRate | null {
  const normalized = String(modelId || '').trim().toLowerCase().replace(/^models\//, '');
  if (!normalized) return null;
  const overrides = loadPricingOverrides();
  const hit = matchTableRate(normalized, overrides, Object.keys(overrides).sort((a, b) => b.length - a.length));
  if (hit) return hit;
  return matchTableRate(normalized, DEFAULT_MODEL_PRICING_TABLE, DEFAULT_PREFIXES);
}

export function resolveEffectiveTierRate(
  rate: ModelPricingRate,
  totalContextTokens: number
): TieredRate {
  if (totalContextTokens > LONG_CONTEXT_THRESHOLD_TOKENS && rate.above200k) {
    return rate.above200k;
  }
  return rate;
}

export function estimateStepCostUsd(
  modelId: string,
  uncachedInputTokens: number,
  cacheReadTokens: number,
  outputTokens: number
): StepCostBreakdown | null {
  const rate = findModelPricing(modelId);
  if (!rate) return null;

  const uncached = Math.max(0, Number(uncachedInputTokens) || 0);
  const cached = Math.max(0, Number(cacheReadTokens) || 0);
  const out = Math.max(0, Number(outputTokens) || 0);
  const tier = resolveEffectiveTierRate(rate, uncached + cached);
  const inputUsd = (uncached / 1_000_000) * tier.input;
  const cacheReadUsd = (cached / 1_000_000) * tier.cacheRead;
  const outputUsd = (out / 1_000_000) * tier.output;
  const cacheSavedUsd = Math.max(0, (cached / 1_000_000) * tier.input - cacheReadUsd);

  return { totalUsd: inputUsd + cacheReadUsd + outputUsd, inputUsd, cacheReadUsd, outputUsd, cacheSavedUsd };
}

export function getModelCacheTtlSeconds(modelId: string): number {
  const lower = String(modelId || '').toLowerCase();
  if (lower.includes('carbon')) return 90;
  if (lower.includes('opus')) return 120;
  if (lower.includes('neon') || lower.includes('hydrogen') || lower.includes('argon') || lower.includes('orchestrator')) return 180;
  return 300;
}

export function classifyColdCacheFlag(params: {
  prevFinishedAtMs: number;
  currCreatedAtMs: number;
  prevModelId: string;
  currModelId: string;
  prevCompacted: boolean;
}): AnomalyFlag | null {
  if (params.prevCompacted) return 'post_compact_rebuild';
  if (params.prevModelId && params.currModelId && params.prevModelId !== 'unknown' && params.currModelId !== 'unknown' && params.prevModelId !== params.currModelId) {
    return 'model_switch_miss';
  }
  if (params.prevFinishedAtMs > 0 && params.currCreatedAtMs > params.prevFinishedAtMs) {
    if ((params.currCreatedAtMs - params.prevFinishedAtMs) / 1000 > getModelCacheTtlSeconds(params.currModelId)) return 'cache_ttl_expired';
  }
  return null;
}

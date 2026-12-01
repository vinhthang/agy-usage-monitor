import type { ModelIdentity, ModelPricingRate, StepCostBreakdown } from './types.ts';

export interface ClientModelConfigLike {
  label?: string;
  modelId?: string;
  modelOrAlias?: { model?: string; alias?: string };
  quotaInfo?: { remainingFraction?: number; resetTime?: string };
}

/**
 * Reference list prices (USD per 1M tokens) for API-equivalent cost estimation.
 * Unknown models strictly return null rather than fabricating $0.00.
 */
export const MODEL_PRICING_TABLE: Record<string, ModelPricingRate> = {
  'gemini-4-neon': { input: 2.0, cacheRead: 0.2, output: 12.0, family: 'gemini', label: 'Gemini 4 Neon' },
  'gemini-4-carbon': { input: 1.5, cacheRead: 0.15, output: 10.0, family: 'gemini', label: 'Gemini 4 Carbon' },
  'gemini-4-hydrogen': { input: 0.3, cacheRead: 0.03, output: 2.5, family: 'gemini', label: 'Gemini 4 Hydrogen' },
  'gemini-3.8-flash': { input: 0.3, cacheRead: 0.03, output: 2.5, family: 'gemini', label: 'Gemini 3.8 Flash' },
  'gemini-flash-worker': { input: 0.15, cacheRead: 0.015, output: 0.6, family: 'gemini', label: 'Gemini Flash Worker' },
  'gemini-pro-orchestrator': { input: 2.0, cacheRead: 0.2, output: 12.0, family: 'gemini', label: 'Orchestrator' },
  'claude-opus-5-5': { input: 15.0, cacheRead: 1.5, output: 75.0, family: 'claude', label: 'Claude Opus 5.5' },
  'claude-sonnet-5-5': { input: 3.0, cacheRead: 0.3, output: 15.0, family: 'claude', label: 'Claude Sonnet 5.5' },
  'claude-opus-4-5': { input: 15.0, cacheRead: 1.5, output: 75.0, family: 'claude', label: 'Claude Opus 4.5' },
  'claude-sonnet-4-5': { input: 3.0, cacheRead: 0.3, output: 15.0, family: 'claude', label: 'Claude Sonnet 4.5' },
  'gpt-5': { input: 2.5, cacheRead: 0.25, output: 10.0, family: 'gpt', label: 'GPT-5' },
};

const KNOWN_PREFIXES = Object.keys(MODEL_PRICING_TABLE).sort((a, b) => b.length - a.length);

export function buildDynamicModelMap(
  configs: ClientModelConfigLike[] = []
): Map<string, ModelIdentity> {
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
  const lower = clean.toLowerCase();
  const family = detectFamily(lower);
  const label = customLabel && customLabel.trim() ? customLabel.trim() : clean || 'Unknown';
  return {
    rawModel: clean,
    modelId: clean || 'unknown',
    label,
    family,
  };
}

function extractEffortSuffix(normalized: string): string {
  if (/(?:^|[-_])xhigh$/.test(normalized)) return ' (XHigh)';
  if (/(?:^|[-_])high$/.test(normalized)) return ' (High)';
  if (/(?:^|[-_])medium$/.test(normalized)) return ' (Medium)';
  if (/(?:^|[-_])low$/.test(normalized)) return ' (Low)';
  return '';
}

export function resolveModelIdentity(
  rawModel: unknown,
  dynamicMap?: ReadonlyMap<string, ModelIdentity>
): ModelIdentity {
  const raw = String(rawModel || '').trim();
  if (!raw) {
    return { rawModel: '', modelId: 'unknown', label: 'Unknown', family: 'unknown' };
  }
  const hit = dynamicMap?.get(raw);
  if (hit) return hit;

  const normalized = raw.toLowerCase().replace(/^models\//, '');
  if (dynamicMap?.has(normalized)) {
    return dynamicMap.get(normalized)!;
  }

  for (const prefix of KNOWN_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}-`) || normalized.startsWith(`${prefix}_`)) {
      const rate = MODEL_PRICING_TABLE[prefix];
      return {
        rawModel: raw,
        modelId: normalized,
        label: `${rate.label}${extractEffortSuffix(normalized)}`,
        family: rate.family,
      };
    }
  }

  return classifyModelId(raw);
}

export function findModelPricing(modelId: string): ModelPricingRate | null {
  const normalized = String(modelId || '').trim().toLowerCase().replace(/^models\//, '');
  if (!normalized) return null;
  if (MODEL_PRICING_TABLE[normalized]) return MODEL_PRICING_TABLE[normalized];

  for (const prefix of KNOWN_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}-`) || normalized.startsWith(`${prefix}_`)) {
      return MODEL_PRICING_TABLE[prefix];
    }
  }
  return null;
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

  const inputUsd = (uncached / 1_000_000) * rate.input;
  const cacheReadUsd = (cached / 1_000_000) * rate.cacheRead;
  const outputUsd = (out / 1_000_000) * rate.output;
  const uncachedEquivalent = (cached / 1_000_000) * rate.input;
  const cacheSavedUsd = Math.max(0, uncachedEquivalent - cacheReadUsd);

  return {
    totalUsd: inputUsd + cacheReadUsd + outputUsd,
    inputUsd,
    cacheReadUsd,
    outputUsd,
    cacheSavedUsd,
  };
}

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ClientModelConfigLike } from './pricing.ts';
import type { RawTrajectoryStep } from './step-metrics.ts';

export interface LsEndpoint {
  addr: string;
  csrfToken: string;
  source: 'env' | 'hub';
}

export interface UserStatusResponse {
  userStatus?: {
    planStatus?: {
      planInfo?: {
        teamsTier?: string;
        planName?: string;
        monthlyPromptCredits?: number;
        monthlyFlowCredits?: number;
      };
      availablePromptCredits?: number;
      availableFlowCredits?: number;
    };
    cascadeModelConfigData?: {
      clientModelConfigs?: ClientModelConfigLike[];
    };
  };
}

export interface TrajectoryResponse {
  trajectory?: {
    trajectoryId?: string;
    cascadeId?: string;
    steps?: RawTrajectoryStep[];
  };
}

export interface QuotaSummaryBucketRaw {
  bucketId?: string;
  displayName?: string;
  description?: string;
  window?: string;
  remainingFraction?: number;
  resetTime?: string;
  disabled?: boolean;
}

export interface UserQuotaSummaryResponse {
  response?: {
    groups?: Array<{
      displayName?: string;
      description?: string;
      buckets?: QuotaSummaryBucketRaw[];
    }>;
    description?: string;
  };
}

function isLoopbackAddress(rawAddr: string): boolean {
  const clean = String(rawAddr || '').trim();
  if (!clean) return false;
  try {
    const parsed = new URL(clean.includes('://') ? clean : `http://${clean}`);
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function isPidAlive(pid: unknown): boolean {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return true;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

export function discoverLsEndpoint(options: {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
} = {}): LsEndpoint | null {
  const env = options.env ?? process.env;
  const envAddr = String(env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const envToken = String(env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (envAddr && isLoopbackAddress(envAddr)) {
    return { addr: envAddr, csrfToken: envToken, source: 'env' };
  }

  const geminiDir = env.ANTIGRAVITY_GEMINI_DIR || join(options.homeDir ?? homedir(), '.gemini');
  const candidateDirs = [
    join(geminiDir, 'antigravity', 'daemon'),
    join(geminiDir, 'antigravity-cli', 'daemon'),
  ];

  const candidates: Array<{ mtimeMs: number; addr: string; csrfToken: string }> = [];
  for (const dir of candidateDirs) {
    if (!existsSync(dir)) continue;
    try {
      for (const name of readdirSync(dir)) {
        if (!/^hub_.*\.json$/i.test(name)) continue;
        const full = join(dir, name);
        try {
          const parsed = JSON.parse(readFileSync(full, 'utf8')) as {
            pid?: number;
            httpPort?: number;
            csrfToken?: string;
          };
          if (!isPidAlive(parsed.pid)) continue;
          const port = Number(parsed.httpPort);
          const token = String(parsed.csrfToken || '').trim();
          if (!Number.isInteger(port) || port <= 0 || port > 65535 || !token) continue;
          const mtimeMs = statSync(full).mtimeMs;
          candidates.push({ mtimeMs, addr: `127.0.0.1:${port}`, csrfToken: token });
        } catch {
          // ignore malformed or transient hub json
        }
      }
    } catch {
      // ignore unreadable daemon dir
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (candidates.length === 0) return null;
  return { addr: candidates[0].addr, csrfToken: candidates[0].csrfToken, source: 'hub' };
}

export class LsClient {
  private cachedEndpoint: LsEndpoint | null = null;
  private readonly timeoutMs: number;

  constructor(options: { timeoutMs?: number } = {}) {
    this.timeoutMs = options.timeoutMs ?? 3000;
  }

  private getEndpoint(forceRefresh = false): LsEndpoint | null {
    if (!this.cachedEndpoint || forceRefresh) {
      this.cachedEndpoint = discoverLsEndpoint();
    }
    return this.cachedEndpoint;
  }

  async callRpc<T>(method: string, body: Record<string, unknown> = {}): Promise<T> {
    let ep = this.getEndpoint(false);
    if (!ep) {
      throw new Error('Language Server endpoint unavailable');
    }

    const doFetch = async (endpoint: LsEndpoint): Promise<Response> => {
      if (!isLoopbackAddress(endpoint.addr)) {
        throw new Error('Refusing non-loopback LS address');
      }
      const base = endpoint.addr.includes('://') ? endpoint.addr : `http://${endpoint.addr}`;
      return fetch(`${base}/exa.language_server_pb.LanguageServerService/${method}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(endpoint.csrfToken ? { 'x-codeium-csrf-token': endpoint.csrfToken } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    };

    let res: Response;
    try {
      res = await doFetch(ep);
      if (res.status === 401 || res.status === 403) {
        ep = this.getEndpoint(true);
        if (!ep) throw new Error(`HTTP ${res.status}`);
        res = await doFetch(ep);
      }
    } catch (err) {
      const code = (err as { cause?: { code?: string }; code?: string })?.cause?.code || (err as { code?: string })?.code;
      if (code === 'ECONNREFUSED') {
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
    return (await res.json()) as T;
  }

  async getUserStatus(): Promise<UserStatusResponse> {
    return this.callRpc<UserStatusResponse>('GetUserStatus', {});
  }

  async retrieveUserQuotaSummary(): Promise<UserQuotaSummaryResponse> {
    return this.callRpc<UserQuotaSummaryResponse>('RetrieveUserQuotaSummary', {});
  }

  async getCascadeTrajectory(cascadeId: string): Promise<TrajectoryResponse> {
    return this.callRpc<TrajectoryResponse>('GetCascadeTrajectory', { cascadeId });
  }
}

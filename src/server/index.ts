import { exportSessionMarkdown, UsageAggregator } from '../core/aggregator.ts';
import { LsClient } from '../core/ls-client.ts';
import { buildQuotaPools, buildQuotaPoolsFromSummary } from '../core/quota-pools.ts';
import type { QuotaPoolSummary } from '../core/types.ts';
import { McpStdioServer } from './mcp-stdio.ts';

const aggregator = new UsageAggregator();
const quotaLsClient = new LsClient({ timeoutMs: 2000 });
let cachedPools: { atMs: number; pools: QuotaPoolSummary[] } = { atMs: 0, pools: [] };

async function getQuickQuotaPools(): Promise<QuotaPoolSummary[]> {
  const now = Date.now();
  if (now - cachedPools.atMs < 15_000 && cachedPools.pools.length > 0) {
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
    // Fall back to GetUserStatus below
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

const server = new McpStdioServer({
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
  },
  exportHandoff: async (query) => aggregator.exportHandoff(query),
});

server.attach(process.stdin, process.stdout);
setInterval(() => {
  void getQuickQuotaPools().then((pools) => server.notifyQuotaPools(pools));
}, 60_000).unref();

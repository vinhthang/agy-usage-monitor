import { exportSessionMarkdown, UsageAggregator } from '../core/aggregator.ts';
import { LsClient } from '../core/ls-client.ts';
import { buildQuotaPools, buildQuotaPoolsFromSummary } from '../core/quota-pools.ts';
import { McpStdioServer } from './mcp-stdio.ts';
import { createQuotaPoolPoller, SIDEBAR_POLL_INTERVAL_MS } from './quota-poller.ts';

const aggregator = new UsageAggregator();
const quotaLsClient = new LsClient({ timeoutMs: 2000 });
let server: McpStdioServer;

const poller = createQuotaPoolPoller({
  fetchLivePools: async (now) => {
    try {
      const sum = await quotaLsClient.retrieveUserQuotaSummary();
      const pools = buildQuotaPoolsFromSummary(sum, now);
      if (pools.length > 0) return pools;
    } catch {
      // Fall back to GetUserStatus below
    }
    try {
      const us = await quotaLsClient.getUserStatus();
      const configs = us?.userStatus?.cascadeModelConfigData?.clientModelConfigs || [];
      return buildQuotaPools(configs, now);
    } catch {
      return [];
    }
  },
  onPools: (pools) => server.notifyQuotaPools(pools),
});

server = new McpStdioServer({
  getQuotaPools: () => poller.getPools(false),
  getSnapshot: async (query) => {
    const snap = await aggregator.getSnapshot(query);
    poller.seed(snap.quotaPools, snap.generatedAtMs);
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
  void poller.tick();
}, SIDEBAR_POLL_INTERVAL_MS).unref();

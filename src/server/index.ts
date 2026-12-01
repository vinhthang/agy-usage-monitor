import { exportSessionMarkdown, UsageAggregator } from '../core/aggregator.ts';
import { McpStdioServer } from './mcp-stdio.ts';

const aggregator = new UsageAggregator();

const server = new McpStdioServer({
  getSnapshot: (query) => aggregator.getSnapshot(query),
  exportMarkdown: async (query) => {
    const snap = await aggregator.getSnapshot(query);
    return exportSessionMarkdown(snap);
  },
});

server.attach(process.stdin, process.stdout);

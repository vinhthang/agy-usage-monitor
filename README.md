# AGY Usage Monitor

Clean-room, MIT-licensed, strictly **read-only** telemetry monitor for Google Antigravity (`Antigravity App`, `Antigravity IDE`, and `agy` CLI).

## Why This Exists

- **Native MCP App (`ui://agy-usage-monitor/app.html`)**: Renders inside Antigravity's Right Auxiliary Pane (`aux_pane`) and Left Sidebar (`global`) over `postMessage` — zero localhost HTTP/CORS servers and zero `--remote-debugging-port` CDP injection.
- **100% Read-Only**: Opens `conversation_summaries.db` with `readOnly: true` + `PRAGMA query_only = ON`, reads `~/.gemini/antigravity/daemon/hub_*.json` + Connect RPC (`GetUserStatus`, `GetCascadeTrajectory`) on loopback only, and tails local `language_server.log` (including macOS `~/Library/Logs/Antigravity/language_server.log`) + `cli-*.log`.
- **Never Mutates Host Config**: Never edits launchers, shortcuts, `.desktop` files, `argv.json`, `config.json`, or `settings.json`, and never scrapes OAuth secrets or proxies CloudCode traffic.
- **Near-Zero Prompt Footprint**: Exposes a single `open_usage_monitor` entrypoint; live polling (`app_get_snapshot`) and Markdown export (`app_export_markdown`) use `visibility: ["app"]` and are hidden from the model.

## Features

- **Overview**: 6-card Bento summary (`Avg Speed tok/s`, `Avg TTFT`, `Latest Context & Cache %`, `Tightest Quota`, `Session Tokens`, `Est. Cost`), Quota Pool progress bars with **even linear-pace markers**, Cached vs Uncached context split, and Main + Subagent/Swarm list.
- **Steps**: Searchable, sortable per-step telemetry (`Context`, `Cache %`, `Output / Thinking`, `TTFT`, `TPS`, `USD Cost`) with anomaly filters (`low_cache`, `slow_ttft`, `context_spike`, `compaction`).
- **Analytics**: `1d / 7d / 14d / 30d / All` historical rollups, SVG daily bar chart, 90-day activity heatmap, and Top Models / Workspaces rankings.
- **Safety**: Live health badges (`LS RPC`, `SQLite RO`, `Safety Log`) and counters for `agy_tool_safety`, `sir_flash_lite`, `severe_internal_risks_agy`, and HTTP `429`.

## Development & Verification

```bash
npm install
npm run typecheck
npm run build
npm test
npm run verify:dist
```

## Opt-In `agy` CLI Statusline

Print the `statusLine` snippet without modifying any file on disk:

```bash
node dist/cli-statusline.mjs --print-config
```

---
name: usage-monitor
description: Open the read-only AGY Usage Monitor dashboard, inspect live TPS/TTFT/context/quota metrics, or print opt-in Antigravity CLI statusLine configuration.
---

# AGY Usage Monitor

`agy-usage-monitor` is a strictly read-only telemetry plugin and MCP App (`ui://agy-usage-monitor/app.html`). It never modifies host binaries, Electron launchers, `argv.json`, or `settings.json`, and it opens zero localhost HTTP/CORS ports.

## Opening the Dashboard

Call the `open_usage_monitor` MCP tool (all parameters optional):
- From the side pane `+` menu or left sidebar: Antigravity invokes `open_usage_monitor` with `{}` and mounts the interactive UI in `aux_pane` or `global`.
- From chat: pass optional `{ conversationId, range, tab }` (`tab`: `"overview" | "steps" | "analytics" | "safety"`, `range`: `"1d" | "7d" | "14d" | "30d" | "all"`).
- The UI polls `app_get_snapshot` (`visibility: ["app"]`) and exports Markdown reports via `app_export_markdown` (`visibility: ["app"]`).

## Opt-In `agy` CLI Statusline

To display a compact live capsule (`state · model · ctx% · <countdown> <5h%> · wk <wk%> · subagents · $cost`) in the `agy` terminal CLI without letting the plugin touch your settings automatically, run:

```bash
node ~/.gemini/config/plugins/agy-usage-monitor/dist/cli-statusline.mjs --print-config
```

Merge the printed `"statusLine"` block manually into `~/.gemini/antigravity-cli/settings.json` (or manage it with `/statusline` in `agy`).

---
name: usage-monitor
description: Open the read-only AGY Usage Monitor dashboard, inspect live TPS/TTFT/context/quota metrics, or print opt-in Antigravity CLI statusLine configuration. Don't use for general Antigravity usage or non-telemetry settings (use antigravity-guide).
---

# AGY Usage Monitor

`agy-usage-monitor` is a strictly read-only telemetry plugin and MCP App (`ui://agy-usage-monitor/app.html`). It never modifies host binaries, Electron launchers, `argv.json`, or `settings.json`, and it opens zero localhost HTTP/CORS ports.

## Opening the Dashboard

Call the `open_usage_monitor` MCP tool (all parameters optional):
- From the side pane `+` menu or left sidebar: Antigravity invokes `open_usage_monitor` with `{}` and mounts the interactive UI in `aux_pane` or `global`.
- From chat: pass optional `{ conversationId, range, tab }` (`tab`: `"overview" | "steps" | "analytics" | "safety"`, `range`: `"1d" | "7d" | "14d" | "30d" | "all"`).
- The UI polls `app_get_snapshot` (`visibility: ["app"]`) and exports Markdown reports or session handoffs via `app_export_markdown` and `app_export_handoff` (`visibility: ["app"]`).

## Opt-In `agy` CLI Statusline & Offline Burn Audit

To display a compact live capsule (`state · model · ctx% · ttl · <countdown> <5h%> · <wk_countdown> <wk%> · subagents · $cost`, routed to the active model family) in the `agy` terminal CLI without letting the plugin touch your settings automatically, run:

```bash
node ~/.gemini/config/plugins/agy-usage-monitor/dist/cli-statusline.mjs --print-config
```

Supported CLI flags: `--preset compact|balanced|full`, `--json`, and `--audit` (offline P50/P90 first-edit context and cold-cache overhead report).

Merge the printed `"statusLine"` block manually into `~/.gemini/antigravity-cli/settings.json` (or manage it with `/statusline` in `agy`).

## Native Antigravity Companion Controls
- **Antigravity App (`v2.38.0+`)**: Enable **Settings > Appearance > Context and quota indicator** for inline composer context/quota tracking.
- **Antigravity CLI (`v1.5.14–v1.5.16+`)**: Check live mid-turn quota with `/usage` (`/quota`), inspect compaction thresholds with `/context` (overridable via `AGY_CLI_AUTO_COMPACT_OVERRIDE=80%`), and stream live reasoning with `/thinking [on|off]`.

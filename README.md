# AGY Usage Monitor

[![CI](https://github.com/vinhthang/agy-usage-monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/vinhthang/agy-usage-monitor/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 22.18](https://img.shields.io/badge/Node.js-%3E%3D22.18-339933)](package.json)

Clean-room, MIT-licensed, strictly **read-only** telemetry monitor and MCP App (`ui://agy-usage-monitor/app.html`) for **Google Antigravity** (`Antigravity App`, `Antigravity IDE`, **Antigravity Remote Web**, and `agy` CLI).

---

## Highlights

- **Native MCP App (`postMessage`, zero open ports)**: Renders inside Antigravity's Right Auxiliary Pane (`aux_pane`), Left Sidebar (`global`), and **Antigravity Remote Web** directly over MCP App RPC — zero localhost HTTP/CORS servers and zero `--remote-debugging-port` Electron CDP injection.
- **Live Topbar & Sidebar Quota Capsule**: Dynamically updates the tool and entrypoint title via `notifications/tools/list_changed` (e.g., `Usage Monitor · 4h 15m 92% · Wk 50%`), replacing static `5h` labels with a live rolling reset countdown alongside the weekly limit.
- **Dual-Window Quota Pacing, Burn Runway & Offline Cache (`RetrieveUserQuotaSummary`)**: Tracks both the rolling **5-Hour Limit** and **Weekly Limit** across **Gemini 4** (`Neon`, `Carbon`, `Hydrogen`, `Orchestrator`) and **Claude & GPT** pools, complete with linear **even-pace target ticks**, rolling **burn-rate runway (`Depletes ~...`)**, paused-when-weekly-exhausted detection, proto3 zero-fraction handling, and stale offline cache fallback (`quota-cache.json`) when the Language Server is unreachable.
- **Context X-Ray, Cache TTL Countdown & `/compact` Advisor**: Breaks active context into 5 composition buckets (`System, Rules & Tools`, `Tool & File Outputs`, `Assistant & Thinking`, `Subagents & Swarm`, `User Prompts`) with **`200k` long-context tier** & **Auto-Compact** watermark ticks, live per-model **KV-Cache TTL countdown** (`90s` Carbon, `120s` Opus, `180s` Neon/Hydrogen), deterministic **`/compact` break-even turn calculator**, and 1-click **Copy Handoff** (`app_export_handoff`).
- **Instant Session Switcher (`Ctrl+K` / `⌘K`)**: Fuzzy-search across recent root conversations and auto-follow the latest running session without leaving the dashboard.
- **Near-Zero Prompt Footprint**: Registers a single model-visible tool (`open_usage_monitor`), while polling (`app_get_snapshot`) and Markdown/Handoff exports (`app_export_markdown`, `app_export_handoff`) use `visibility: ["app"]` so they stay hidden from LLM context.

---

## Read-Only Security & Privacy Architecture

| Surface | Source Read | Read-Only Guarantee |
|---|---|---|
| **Session & Subagent Index** | `~/.gemini/antigravity/conversation_summaries.db` | Opened via `node:sqlite` with `{ open: true, readOnly: true }` + `PRAGMA query_only = ON` (plus `?mode=ro&immutable=1` fallback for WAL-less read-only dirs) |
| **Live Quotas & Trajectories** | `hub_*.json` + Loopback Connect RPC (`GetUserStatus`, `RetrieveUserQuotaSummary`, `GetCascadeTrajectory`) | Strictly pinned to `127.0.0.1` / `localhost` / `::1`; refuses non-loopback addresses |
| **Fallback Transcript Metrics** | `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl` | Read-only JSONL parser; safely ignores incomplete trailing appends |
| **Safety Monitor & 429 Tailer** | Desktop `language_server.log` (`~/Library/Logs/Antigravity/` on macOS, `~/.config/Antigravity/logs/` on Linux, `%APPDATA%` on Windows) & `~/.gemini/antigravity/log/cli-*.log` | Incremental byte-offset reader that handles rotation/truncation and deduplicates multi-line LLM safety evaluations |
| **Host Binaries & Settings** | *None* | Never touches launchers, shortcuts, `.desktop` entries, `argv.json`, `config.json`, or `settings.json`; never reads or forwards OAuth tokens externally. Reads optional user `pricing.json` override and writes only `ledger-cache.json` / `quota-cache.json` (`plugin_data`) |

---

## Dashboard Walkthrough

1. **Overview**
   - **6-Card Bento Summary**: `Output Speed` (`tok/s`), `Avg TTFT` (`ms`), `Active Context` & `Cache hit %`, `Quota Remaining` (`4h 15m 92% · Wk 50%`), `Session Tokens` (`Out · Think`), and `Est. API Cost`.
   - **Model Quota Pools**: Per-window progress bars (`5-Hour Limit` + `Weekly Limit`) with linear pace badges (`Under pace`, `On pace`, `Burning fast`) and vertical target ticks.
   - **Context Cache & Session Agents**: Visual Cached-vs-Uncached input bar plus Main + Subagent/Swarm roster filterable from the topbar.
2. **Steps**
   - Searchable, sortable per-turn telemetry (`Context`, `Cache Hit`, `Output (Think)`, `TTFT`, `Speed`, `Est. Cost`) with anomaly chips (`Flagged`, `Low Cache`, `TTL Expired`, `Model Switch`, `Post-Compact`, `Slow TTFT`, `Context Spike`, `Compacted`).
3. **Analytics**
   - `24h / 7d / 14d / 30d / All Time` rollups attributing multi-model turns (`byModel`) and calendar days (`byDate`) accurately, showing exact API-equivalent spend (with `>200k` long-context tiered pricing), real KV-cache USD savings (`saved $...`), an SVG daily token chart, a 90-day activity heatmap, and Top Models / Top Workspaces tables.
4. **Safety**
   - Health cards for `Language Server`, `Session Database`, `Tool Safety Gate` (`agy_tool_safety`), `Flash-Lite Pre-check` (`sir_flash_lite`), `Deep Risk Review` (`severe_internal_risks_agy`), and `Rate Limits (429)` plus the recent event log.

### Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+K` / `⌘K` | Toggle searchable Session Switcher modal |
| `↑` / `↓` / `Enter` / `Esc` | Navigate and select session inside modal |
| `1` – `4` | Switch between `Overview`, `Steps`, `Analytics`, `Safety` tabs |
| `/` | Focus step search box (on `Steps` tab) |

---

## Installation (Antigravity Plugin)

Committed `dist/` bundles are included so the plugin runs directly with Node.js `>= 22.18`:

```bash
mkdir -p ~/.gemini/config/plugins
git clone https://github.com/vinhthang/agy-usage-monitor.git ~/.gemini/config/plugins/agy-usage-monitor
cd ~/.gemini/config/plugins/agy-usage-monitor
npm ci && npm run build   # optional if rebuilding from source
```

Enable **AGY Usage Monitor** in Antigravity's Plugins Manager (`Extensions / Plugins`), then open **Usage Monitor** from the side pane `+` menu or left sidebar (or ask Antigravity: *"Open the Usage Monitor panel"*). Because Antigravity renders MCP Apps over `postMessage`, the panel also works automatically when accessing your workstation through **Antigravity Remote Web**.

### Opt-In `agy` CLI Statusline

To inspect your live statusline capsule (`● working · Gemini 4 Neon (High) · ctx 42% · 4h 15m 92% · wk 50% · $0.123`) in the terminal `agy` CLI without any automatic config mutation, print the ready-to-paste snippet:

```bash
node ~/.gemini/config/plugins/agy-usage-monitor/dist/cli-statusline.mjs --print-config
```

Active-family routing prioritizes the active model's quota pool (`--preset compact|balanced|full`, `--json`). You can also run a 10-second offline burn audit across local session history (P50/P90 first-edit context, uncached overhead, top models/sessions):

```bash
node ~/.gemini/config/plugins/agy-usage-monitor/dist/cli-statusline.mjs --audit
```

Merge the printed `"statusLine"` object into `~/.gemini/antigravity-cli/settings.json` (or manage it via `/statusline` inside `agy`).

---

## Measurement Caveats & Scope

- **Per-Agent Tokens vs. Global Quota Multipliers**: `5-Hour Limit` and `Weekly Limit` bars come from the Language Server's global model pools, whereas per-agent numbers reflect local step/transcript token counts and reference API list prices. The dashboard shows **which agent consumed the most tokens**, not which agent consumed the most server-side quota — backend quota multipliers (such as custom-agent or tier multipliers) are not exposed inside raw token counts.
- **Local Host Scope vs. Remote `agy` Machines**: Accessing your workstation through **Antigravity Remote Web** works automatically because the UI communicates via MCP `postMessage` on that workstation. Monitoring a **separate remote SSH or cloud `agy` host** requires installing `agy-usage-monitor` on that remote host, since telemetry reads local `~/.gemini`, loopback `hub_*.json`, and local SQLite.
- **Reference Pricing (`2026-12-01`) & Custom Overrides**: `Est. API Cost` uses API-equivalent list rates effective **`2026-12-01`** (10% cache-read tier; canonical defaults in [`config/pricing.default.json`](config/pricing.default.json)), with unknown models shown as `—`:

  | Model Family | Uncached In ($/1M) | Cache Read ($/1M) | Output ($/1M) |
  |---|---:|---:|---:|
  | **Gemini 4 Carbon** | $4.00 | $0.40 | $20.00 |
  | **Gemini 4 Neon** / Orchestrator | $3.00 | $0.30 | $15.00 |
  | **Gemini 4 Hydrogen** / Argon | $1.50 | $0.15 | $7.50 |

  To override rates without rebuilding, copy `config/pricing.default.json` to `~/.gemini/antigravity/plugin_data/agy-usage-monitor/pricing.json` (or point `AGY_USAGE_MONITOR_PRICING_FILE` at a JSON file).
- **Analytics & Log Bounds**: `Analytics` attributes each root session (main + subagents) to its primary model and `last_modified_time` calendar day across the latest **500** SQLite sessions; fallback `transcript.jsonl` reads are tail-capped at **16 MB** per file and `language_server.log` initial reads at **8 MB**.

---

## Development & Verification

```bash
npm ci
npm run typecheck
npm run build
npm test
npm run verify:dist
```

All source modules under `src/` are kept modular (`< 300` lines each), and GitHub Actions CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs `typecheck`, `verify:dist`, and `node --test` across `ubuntu-latest`, `macos-latest`, and `windows-latest` on Node `22.18.0`.

---

## License

[MIT](LICENSE) — Clean-room implementation built exclusively on `@modelcontextprotocol/ext-apps` and Node.js built-in modules (`node:sqlite`, `node:fs`, `node:test`).

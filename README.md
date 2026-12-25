<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.png">
  <img alt="Inferencache: Examine your logs. Locate the waste." src="docs/assets/banner-dark.png" width="100%">
</picture>

<br />
<br />

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-1f1f1f?style=flat-square)](LICENSE)
[![CI](https://github.com/lavondev/inferencache/actions/workflows/ci.yml/badge.svg)](https://github.com/lavondev/inferencache/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/lavondev/inferencache?style=flat-square&color=e35d56)](https://github.com/lavondev/inferencache/releases)
[![npm](https://img.shields.io/npm/v/%40inferencache%2Fcache?style=flat-square&color=e35d56)](https://www.npmjs.com/package/@inferencache/cache)
[![Node >= 20](https://img.shields.io/badge/Node-%E2%89%A520-1f1f1f?style=flat-square)](packages/cache/package.json)
[![Zero Dependencies](https://img.shields.io/badge/Runtime%20Deps-0-1f1f1f?style=flat-square)](packages/cache/package.json)

**[Website](https://inferencache.com)** · **[Quickstart](#quickstart)** · **[The dashboard](#the-dashboard)** · **[The terminal](#the-terminal)** · **[What it finds](#what-it-finds)** · **[Privacy](#privacy-and-safety)** · **[CLI reference](#cli-reference)** · **[Troubleshooting](#troubleshooting)**

</div>

---

Coding agents waste tokens in ways a token counter can't show you. A prompt cache goes cold after a five-minute pause and the next turn resends the whole conversation at full price. A tool fails and the agent retries it four times. An MCP server you never call adds thousands of tokens to every session. A 97% cache hit rate can still hide all of it.

**Inferencache** reads the session logs **Claude Code**, **Codex** and **Antigravity** already keep on your disk, finds where the tokens went, and ranks the fixes. It is a local dashboard and CLI with zero runtime dependencies. It never sits between you and your agent: no proxy, no hooks, no telemetry, and nothing leaves your machine.

## Quickstart

You need [Node.js](https://nodejs.org/) 20 or newer, on macOS, Linux or Windows. Then run:

```bash
npx @inferencache/cache dashboard --open
```

This opens the dashboard at [http://localhost:8788/dashboard](http://localhost:8788/dashboard). It reads the logs of whichever agents you use, from their usual folders, and there's nothing to configure. If port 8788 is taken, it moves to the next free port and prints the address. Press `Ctrl+C` to stop it.

For a quick look without the browser:

```bash
npx @inferencache/cache usage --compact
```

## The dashboard

Three pages share one toolbar: pick **one agent or all**, count in **tokens or API dollars**, and choose a **range** (24 hours, 7 days, 30 days or 3 months). Press `⌘K` (or `Ctrl+K`) to search pages, findings and sessions, and use the moon icon for light or dark mode. The share button turns your totals into an image to post, with no project names, paths or prompts on it.

### Overview: how much went to waste, and where

<p align="center">
  <img src="docs/assets/dashboard-overview.png" alt="The Overview page: 12.1M tokens went to waste, a table of tokens per agent by period, a ring showing the causes, and five signals: cache breaks, failed calls, tools never called, oversized outputs and time spent waiting" width="880" />
</p>

The headline is the waste in your range. The table breaks your agents' tokens down by period, and the ring shows the causes: pauses that let the cache expire, cache misses while you were active, and failed tool calls. The strip underneath counts each signal. Below it, **Fixes to make** and **What we found** rank every finding by what it costs you.

### Diagnostics: the fixes, ranked, with rules to paste

<p align="center">
  <img src="docs/assets/dashboard-diagnostics.png" alt="The Diagnostics page: problems ranked by tokens on the left, a ring of causes in the middle, an explanation on the right, and the fix with a rule to paste into AGENTS.md" width="880" />
</p>

Each problem on the left opens its causes and the single worst case. Underneath is the fix, with a rule you can paste into `AGENTS.md` or `CLAUDE.md` so your agents stop repeating the mistake. **Copy all rules** copies every rule at once, and **Choose rules** lets you pick.

### Sessions & Work: which sessions, branches and files cost the most

<p align="center">
  <img src="docs/assets/dashboard-work.png" alt="The Sessions and Work page: sessions ranked by tokens, and the selected session's context growing turn by turn" width="880" />
</p>

Pick a session to see its context grow turn by turn, its active time (pauses over 15 minutes left out), its cache hit rate and its cache breaks. **Why it broke** jumps to the explanation, and **Copy session ID** lets you resume it in your agent.

**Copy resume brief** is for a long session whose cache has gone cold. Sending one message there pays full price for the whole conversation again. The brief is a page or two of plain text to paste into a fresh thread instead: your latest request, where the agent stopped, the git branch, how it got there and the files it changed. It is put together from the log on your machine, with no AI. It hides what looks like a password or key, but read it before you share it.

Further down: when in the day the work happens, which folders, git branches and models cost the most, and which files your agents read again and again.

> **About the dollar figures:** they value tokens at each provider's standard API list price, so you can compare agents and models. On a flat monthly plan they are not your bill; they show what is eating your 5-hour and weekly limits. On pay-as-you-go API keys, they are close to what you pay. Switch to **Tokens** to leave prices out.

## The terminal

```bash
npx @inferencache/cache usage                    # the full audit, last 7 days
npx @inferencache/cache usage --compact          # a card that fits in 78 columns, for sharing
npx @inferencache/cache usage --range 30d        # 24h, 7d, 30d or 3m
npx @inferencache/cache usage --agent codex      # claude, codex or antigravity
npx @inferencache/cache usage --range 30d --json # everything, as JSON, for scripts
```

The compact card, here over 30 days of made-up logs:

```text
╭────────────────────────────────────────────────────────────────────────────╮
│ Inferencache · Local Agent Diagnostics (Last 30 days)                      │
│ 100% local · zero proxy · API-equiv waste & cache audit                    │
├────────────────────────────────────────────────────────────────────────────┤
│ Agent       Sess  Cache Hit  Fresh / Cached  Breaks (+$)   Wait  API-Equiv │
│ ─────────── ────  ─────────  ────────────── ──────────── ──────  ───────── │
│ Claude Code   75        86%    22.3M / 121M  56 (+$23.4) 6h 37m    $154.26 │
│ Codex         50        84%       11M / 51M  39 (+$5.87)  3h 4m     $38.13 │
│ Antigravity   43        85%   11.5M / 57.7M  23 (+$6.37) 7h 55m     $63.50 │
│ ─────────── ────  ─────────  ────────────── ──────────── ──────  ───────── │
│ Total        168        85%    44.8M / 230M 118 (+$35.6)  17.6h    $255.88 │
│ Fresh work: 44.8M in+out+write (16%) · Cached: 230M replayed prefix        │
├────────────────────────────────────────────────────────────────────────────┤
│ Cache breaks  118 warm->cold (+$35.61) · 97 idle ~TTL · 21 active          │
│ Friction      154 errors ($13.45)                                          │
├────────────────────────────────────────────────────────────────────────────┤
│ Top Fixes                                                                  │
│ 1. [waste] 20 of 23 Antigravity cache breaks were idle pauses (≥5m est.) · │
│            $5.67                                                           │
│ 2. [waste] 45 of 56 Claude Code cache breaks were ≥5m idle pauses          │
│            ($19.10) -> /clear                                              │
│ 3. [waste] 32 of 39 Codex cache breaks were idle pauses (≥5m est.) ·       │
│            $4.90 -> /new                                                   │
├────────────────────────────────────────────────────────────────────────────┤
│ Parse health: ok · 168 files scanned                                       │
│ Run: npx @inferencache/cache dashboard --open                              │
╰────────────────────────────────────────────────────────────────────────────╯
```

## What it finds

| Finding | What it means | What to do |
| :--- | :--- | :--- |
| **Cache breaks** | A warm context (20k tokens or more) went cold, so the next turn paid full price to send it again. Split into pauses past the cache's 5-minute or 1-hour lifetime, and misses while you were active, such as a changed prompt or tool list. | Run `/compact` before you step away from a large thread, not after: once the cache expires, `/compact` re-reads the whole thread at full price too. Coming back to a cold thread, start fresh (`/clear`, `/new`) if you don't need its history. Batch follow-up edits while the cache is warm. |
| **Fresh work vs. cache reads** | How much of each turn was new input, output and cache writes, and how much was cached history read back. | A high hit rate with large fresh work points to oversized contexts. Compact sooner. |
| **Failed calls and retry spirals** | Tool errors grouped by tool and cause, runs of 3 or more failures in a row, and the tokens spent recovering. | Fix the recurring cause (a wrong path, a flaky command) or add a rule telling the agent how to avoid it. |
| **Tools never called** | MCP servers loaded into every session's first turn and then never used, and what they cost. Measured from Claude Code's logs, which record what each session loads. | Turn off servers you don't use with `/mcp`, or enable them per project. |
| **Oversized outputs** | Tool results of 16 KB or more, whole-file reads that could have been paged, repeated screenshots, and how many later turns carried them. | Read files in ranges, trim command output, take fewer screenshots. |
| **Time spent waiting** | Wall-clock time split into the model thinking and tools running, with pauses over 5 minutes left out. | Long tool time points to slow tests or builds worth caching or narrowing. |
| **Subagent models** | Subagents that inherited your most expensive model for read-only work. | Give research subagents a cheaper model. |
| **Branches, sessions and hot files** | The git branches and sessions that cost the most, and files read whole again and again. | Split long sessions; point agents at the part of a file they need. |
| **Parse health** | Lines it couldn't read, unknown record types and models with no price, reported instead of silently dropped. | Usually nothing. A warning after an agent update means its log format changed; please open an issue. |

## Log formats it reads

Agents change their log formats without notice, so here is exactly what Inferencache reads and how a change shows up.

| Agent | Files | What it uses |
| :--- | :--- | :--- |
| Claude Code | `~/.claude/projects/<folder>/<session>.jsonl`, plus `subagents/*.jsonl` | One line per reply with its token counts, counted once per message id. |
| Codex | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` | `token_usage_record` lines per response (older logs: running totals in `token_count` lines), and the plan's 5-hour and weekly limits. |
| Antigravity | `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl` | `PLANNER_RESPONSE` lines: uncached input, cache reads, output, model and tool calls. `transcript_full.jsonl` is skipped to avoid double counting. |

Each format is covered by tests in [`packages/cache/test`](packages/cache/test), built from made-up records in these shapes, and CI runs them on macOS, Linux and Windows with Node 20, 22 and 24. When an agent update changes its format, the **Parse health** check reports the lines it couldn't read instead of silently dropping them; `usage --json` includes it as `parseHealth`. If you see a warning, please [open an issue](CONTRIBUTING.md#report-a-bug).

## Try it on sample data

From a clone of this repo you can generate 30 days of made-up logs for all three agents and open the dashboard on them, without touching your own. This is how the screenshots above were made, and it's handy for demos and recordings:

```bash
node packages/cache/scripts/demo-logs.mjs /tmp/inferencache-demo
HOME=/tmp/inferencache-demo npx @inferencache/cache dashboard --open
```

On Windows, set `USERPROFILE` instead of `HOME`.

The dashboard's session titles come from the name each agent keeps: `custom-title` and `ai-title` lines and subagents' `.meta.json` (Claude Code), `~/.codex/session_index.jsonl` (Codex), and `~/.gemini/antigravity/annotations/<id>.pbtxt` and `subagents/*.json` (Antigravity). A session with no name shows the start of its first message. Titles and resume briefs appear on the dashboard page only: `usage --json` and the page's JSON export leave them out.

## Privacy and safety

- **Read-only.** It reads `~/.claude/projects` (and only the plan fields of `~/.claude.json`), `~/.codex/sessions` and `~/.codex/archived_sessions`, and Antigravity's `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`. It skips `transcript_full.jsonl`, `browser_sandbox/` and `scratch/`, ignores symlinks, limits how large a line or config file it will read, and leaves `.env` files, `.ssh/`, `.aws/` and private keys out of file lists. It never writes to your agents' folders. When you copy a resume brief it also reads that session's full messages, checks which files its commands named still exist and when they changed, and reads the branch names and last commit from the project's `.git` folder. It doesn't run git.
- **Nothing leaves your machine.** No telemetry and no network calls. The dashboard ships its own fonts, styles and scripts and sends a strict Content Security Policy (`script-src 'self'; style-src 'self'`, no inline code), `X-Frame-Options: DENY` and `X-Content-Type-Options: nosniff`.
- **Only reachable from your machine.** It listens on `127.0.0.1` and answers only to `localhost`, `127.0.0.1` or `[::1]`, so a website can't read your data through a rebound DNS name. Cross-site requests are refused.
- **Never in your agent's path.** No proxy and no hooks, so it can't change what your agent sees or break features such as Claude Code's Tool Search and Remote Control.
- **Reporting a vulnerability:** see [SECURITY.md](SECURITY.md).

## CLI reference

Run any command with `npx @inferencache/cache <command>`, or install it with `npm install -g @inferencache/cache` and run `inferencache <command>`.

| Command | What it does |
| :--- | :--- |
| `dashboard` | Serves the dashboard at `localhost:8788/dashboard`. `--open` opens your browser. |
| `usage` | Prints the audit. `--compact` for the card, `--json` for scripts. |

| Flag | Default | What it does |
| :--- | :--- | :--- |
| `--open` | off | `dashboard`: open the page in your default browser. |
| `--range` | `7d` | `usage`: `24h`, `7d`, `30d` or `3m`. The dashboard has its own range picker. |
| `--agent` | all | `usage`: only `claude`, `codex` or `antigravity`. |
| `--compact` | off | `usage`: the 78-column card. |
| `--json` | off | `usage`: print JSON. |
| `--port` | `8788` | Port for `dashboard`. A port you pass must be free; without one, it moves to the next free port. |
| `--host` | `127.0.0.1` | Address to listen on (`INFERENCACHE_HOST`). |
| `--claude-plan-usd` | detected | Your monthly Claude plan price, to compare against API value (`INFERENCACHE_CLAUDE_PLAN_USD`). |
| `--codex-plan-usd` | detected | Your monthly ChatGPT plan price (`INFERENCACHE_CODEX_PLAN_USD`). |
| `--antigravity-plan-usd` | unset | Your monthly Google AI plan price (`INFERENCACHE_ANTIGRAVITY_PLAN_USD`). |

Logs in other folders: set `CLAUDE_CONFIG_DIR` (several folders separated by commas), `CODEX_HOME` or `ANTIGRAVITY_HOME`.

## Troubleshooting

- **"No logs found" or an agent is missing.** Check that the agent has run on this machine and that its folder is where it usually is; if not, set `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `ANTIGRAVITY_HOME`. Claude Code deletes transcripts older than 30 days unless you raise `cleanupPeriodDays` in its settings, so ranges past 30 days may be thin.
- **Port already in use.** Without `--port`, `dashboard` moves on by itself. With `--port`, pick another port or stop what is using it.
- **A dollar figure ends in `+`.** Some responses came from a model with no public API price, so that total is a lower bound. The parse-health line names the models.

## How prices stay current

Prices live in [`packages/engine/src/pricing/prices.json`](packages/engine/src/pricing/prices.json) and [`packages/cache/src/gemini-prices.json`](packages/cache/src/gemini-prices.json), with the date and source of every price. A [daily job](.github/workflows/price-sync.yml) compares them with LiteLLM's community price map and opens a pull request for new models and changed prices; a person checks each one against the official pricing page before it merges, and the next npm release ships it. The CLI itself never goes online to fetch prices.

## Background research: why there's no semantic cache

Inferencache began as a semantic cache: reuse an earlier AI answer when a new prompt is similar enough. Before building it we measured whether that is safe, and it isn't, so the product became the log audit above. The harness in [`packages/bench`](packages/bench) is open so you can check the numbers.

On the Quora Question Pairs set (40,430 labelled pairs), a strict 0.99 cosine-similarity cutoff still matched questions that Quora labels as different: 61 of 981 hits (6.2%) with BGE-small, and 50 of 604 (8.3%) with MiniLM. The committed results are in [`packages/bench/results/qqp.json`](packages/bench/results/qqp.json); `npm run bench -w @inferencache/bench -- qqp` reruns them. The harness also covers 63,796 LM Arena prompts and 2,902 adversarial traps. Explore it at [inferencache.com/benchmarks](https://inferencache.com/benchmarks).

<p align="center">
  <img src="docs/assets/benchmarks-evidence.png" alt="The benchmarks page: a cosine cutoff slider over 40,430 Quora pairs, with the wrong-hit rate at each cutoff" width="880" />
</p>

<details>
<summary><strong>Reproduce the benchmarks</strong></summary>

```bash
npm install
npm run bench -w @inferencache/bench -- list       # every download and its size, before fetching
npm run bench -w @inferencache/bench -- compare    # local ONNX runtimes: CPU, Core ML, CUDA, DirectML, WebGPU
npm run bench -w @inferencache/bench -- vectors    # HNSW recall and latency at 500K vectors, no downloads
npm run bench -w @inferencache/bench -- qqp        # Quora QQP sweep
npm run bench -w @inferencache/bench -- vcache     # LM Arena 63K comparison
npm run bench -w @inferencache/bench -- hardcases  # adversarial traps
```

See [`packages/bench/README.md`](packages/bench/README.md) for the method and where data is cached (`INFERENCACHE_BENCH_DATA`).

</details>

## Development

```text
inferencache/
├── packages/
│   ├── cache/      # @inferencache/cache: the CLI and the dashboard (dashboard/)
│   ├── engine/     # the price tables and the usage-export audit engine
│   └── bench/      # @inferencache/bench: the semantic-cache benchmarks
├── src/            # inferencache.com (Next.js)
└── docs/assets/    # README images
```

```bash
npm install
npm test             # every test suite
npm run typecheck
npm run lint
npm run dev          # the website, at http://localhost:3000
npm run build -w @inferencache/cache                   # compile the CLI and bundle the dashboard
npm run start -w @inferencache/cache -- dashboard      # run the CLI from source (Node 22.18 or newer)
```

Before a release, CI installs the packed npm tarball on macOS, Linux and Windows with Node 20, 22 and 24 and runs it the way a new user would ([`packages/cache/scripts/smoke.mjs`](packages/cache/scripts/smoke.mjs)).

## Contributing and license

Issues and pull requests are welcome, especially reports of log formats that changed after an agent update (anonymized), and benchmark runs on hardware we haven't covered. See [CONTRIBUTING.md](CONTRIBUTING.md) to get set up, and the [Code of Conduct](CODE_OF_CONDUCT.md).

Licensed under [Apache 2.0](LICENSE). The CLI, dashboard and benchmarks are free to run locally, for good.

<div align="center">
  <br />
  <img src="public/logos/icon-96.png" alt="Inferencache" width="38" />
</div>

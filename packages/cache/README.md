# @inferencache/cache

**Zero-dependency, read-only local forensics for `Claude Code`, `Codex`, and `Antigravity` coding-agent logs.**

Runs 100% locally on Node 20+ with zero external runtime dependencies, zero telemetry, zero hooks, and zero `BASE_URL` proxy required for coding agents. Nothing leaves your machine, and Inferencache never mutates CLI outputs or breaks Claude Code Tool Search or Remote Control.

---

## Quickstart — Audit Your Coding Agents (Zero Proxy)

Launch the local web dashboard and open it directly in your browser:

```bash
npx @inferencache/cache dashboard --open
```

It serves `http://localhost:8788/dashboard`, or the next free port if 8788 is taken.

![The Overview page: tokens that went to waste, by agent and period, with the causes](https://raw.githubusercontent.com/lavondev/inferencache/main/docs/assets/dashboard-overview.png)

Or run a fast audit straight in your terminal:

```bash
npx @inferencache/cache usage --compact
npx @inferencache/cache usage --range 30d --agent claude
npx @inferencache/cache usage --range 30d --agent codex
npx @inferencache/cache usage --range 30d --agent antigravity
npx @inferencache/cache usage --range 30d --json
```

*(From a local clone of this repo on Node 22.18+: `npm run start -w @inferencache/cache -- dashboard --open`.)*

### Engineering forensics beyond passive token counters

Unlike passive token counters (`ccusage`, `tokscale`) that only sum tokens, or lossy proxies and hooks (`headroom`, `rtk`) that rewrite tool outputs in flight, `@inferencache/cache` audits your existing disk transcripts read-only:

- **TTL-aware cache-break forensics:** Classifies warm-to-cold prefix drops (`>=20k` context) into `5m` vs `1h` idle TTL expirations, mid-session prompt/tool shape mutations, and active misses.
- **Non-cache ("fresh work") vs. cache-read split:** Shows why a 97% cache hit rate can still burn 5-hour and weekly quotas via large context replay, cold cache writes, and uncached fresh work.
- **Unused MCP & tool schema tax:** Estimates Turn-1 context overhead (`~4 chars/token`) from declared MCP servers that sit idle across sessions, without touching Claude Code Tool Search.
- **Payload, whole-file & screenshot bloat:** Ranks exact tool-result bytes, `>=16 KB` jumbos, unpaged whole-file reads, repeated screenshots, and bounded downstream re-read amplification.
- **Thinking vs. tool wait-time economics:** Separates model thinking wait from tool streaming/execution (excluding `>5m` user idle gaps).
- **Recurring tool error clusters & retry spirals:** Groups repeated tool failures, `>=3x` retry streaks, and recovery spend.
- **Subagent flagship-inheritance routing:** Spots subagents inheriting flagship models instead of routing read-only research to `flash` or `sonnet`.
- **Git-branch & hot-file spend + parse health:** Surfaces costliest git branches, repeatedly whole-read files, and **parse-health / schema-drift diagnostics** on local JSONL logs.

> **Where logs are read from (read-only):** `~/.claude/projects` (plus plan tier fields only in `~/.claude.json`), `~/.codex/sessions` + `~/.codex/archived_sessions`, and `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl` (skipping `transcript_full.jsonl`, `browser_sandbox/`, and `scratch/`). For session titles, the dashboard also reads `~/.codex/session_index.jsonl` and `~/.gemini/antigravity/annotations/<id>.pbtxt`. **Copy resume brief** reads that session's messages, the change times of files its commands named, and the branch names and last commit in the project's `.git` folder. Override paths with `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and `ANTIGRAVITY_HOME`.

---

## CLI Commands & Flags

| Command / Flag | Default | Purpose |
|---|---|---|
| `dashboard [--open]` | port `8788` | Serves the local UI (`Overview`, `Diagnostics`, `Sessions & Work`); `--open` opens your browser; moves to the next free port when 8788 is taken |
| `usage [--compact]` | `--range 7d` | Prints terminal forensics audit (`--compact` for concise summary) |
| `--agent <NAME>` | all agents | Filter `usage` to `claude`, `codex`, or `antigravity` |
| `--range <PERIOD>` | `7d` | Lookback window for `usage`: `24h`, `7d`, `30d`, or `3m` |
| `--json` | off | Emit structured JSON for `usage` |
| `--port N` | `8788` | Dashboard port; a port you pass must be free |
| `--host` | `127.0.0.1` | Bind address (`INFERENCACHE_HOST`) |
| `--claude-plan-usd N` | auto-detected | Optional monthly Claude plan price (`INFERENCACHE_CLAUDE_PLAN_USD`) |
| `--codex-plan-usd N` | auto-detected | Optional monthly ChatGPT/Codex plan price (`INFERENCACHE_CODEX_PLAN_USD`) |
| `--antigravity-plan-usd N` | unset | Optional monthly Antigravity/Google AI plan price (`INFERENCACHE_ANTIGRAVITY_PLAN_USD`) |

---

## Honest Caveats & Security Guarantees

- **API list prices ≠ subscription bill:** Dollar amounts value tokens at standard API list rates (`prices.json` and `gemini-prices.json`, short-context tier, updated through a daily reviewed pull request) so you can compare models apples-to-apples and spot context leaks that burn 5-hour/weekly quotas on flat plans or raise direct API bills.
- **Retention & log exclusions:** Claude Code prunes transcripts older than 30 days by default unless `cleanupPeriodDays` is raised. Antigravity reads `transcript.jsonl` only and skips `transcript_full.jsonl`, `browser_sandbox/`, and `scratch/`.
- **Privacy, CSP & loopback lock:** The dashboard binds to `127.0.0.1` by default, rejects non-loopback `Host` headers (`localhost`, `127.0.0.1`, `[::1]`) and cross-site fetches (`Sec-Fetch-Site: cross-site`), enforces a strict zero-`'unsafe-inline'` CSP (`script-src 'self'; style-src 'self'`), and skips symlinks and sensitive dotfile/credential paths when reading local logs.

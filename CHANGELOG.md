# Changelog

All notable changes to Inferencache are documented in this file.

## [Unreleased]

### Dashboard
- **Copy resume brief.** Each session in Sessions & Work has a button that copies a short handoff to paste into a fresh thread, instead of paying to send a long, cold conversation again. It holds the latest request, where the agent stopped, the git branch, how it got there and the files it changed. It works for Claude Code, Codex and Antigravity, is put together from the log on your machine with no AI, and hides what looks like a password or key. It is never part of `usage --json` or the JSON export.

## [0.4.1] - 2026-12-24

### Fixed
- The session waves in Sessions & Work no longer drop flat and rise again every ten seconds. A refresh leaves them alone unless a session changed, and then they update in place.
- The session panel's "Ran for" is now "Active time": the time between replies, leaving out pauses over 15 minutes. Before, a session resumed days later counted every hour in between. `usage --json` and the JSON export carry it as `activeMs` on each session.

## [0.4.0] - 2026-12-22

### Dashboard
- **Share your numbers.** The share button in the top bar turns the range in view into images sized for a post: re-reads, plan value, the worst pause and waste. Copy or download the image and copy the text to go with it. Images hold counts only, never project names, paths or prompts, and nothing is uploaded. Images made from the demo logs are marked "Sample data".
- **Sessions have titles.** Each session in Sessions & Work shows what it was about, with its folder and date below. Titles are the names Claude Code, Codex and Antigravity already keep on this machine, or the start of the first message when there is none.
- Filtering Sessions & Work to one agent lists that agent's own top sessions. Before, an agent with none among the costliest eight overall showed no list.
- The session panel shows where the cost went: re-reading context, storing context, new input and the agent's output, in dollars or tokens. `usage --json` and the JSON export carry the same numbers as `spend` on each session.
- A session on a model with no list price says "No price" instead of $0.00.
- Titles appear on the dashboard page only. `usage --json` and the page's JSON export leave them out.

## [0.3.4] - 2026-12-22

### Fixed
- Claude Code image blocks in tool results are now counted as `mediaCount` instead of adding their base64 payload length to text bytes and Oversized outputs token estimates (#10).

## [0.3.3] - 2026-12-18

### Site and docs
- The landing page's example audit and subagent trace open on their finished results instead of empty or zeroed cards, then replay.
- Dollar figures are labelled as API-equivalent, with what that means on a flat subscription, and a short glossary explains cache TTL, cache cliffs, fresh work, compaction and retry spirals.
- The spend card's rolling digits no longer read as a run of 0–9 in screen readers' text and copy-paste.
- The semantic-cache benchmarks are presented as the background research behind the product, with the exact figures and the command that reproduces them.
- New CONTRIBUTING.md and CODE_OF_CONDUCT.md, and a README section on which log formats are read and tested.

## [0.3.2] - 2026-12-18

### CLI
- The CLI has two commands, `dashboard` and `usage`. The unreleased `start` and `report` commands and their flags are removed until that feature ships.
- The dashboard no longer opens or creates a database, so it writes nothing to disk.
- An unknown or malformed flag prints a one-line message and the help instead of a stack trace.
- Releases publish to npm only; the Docker image is discontinued.

## [0.3.1] - 2026-12-18

### Dashboard
- The dashboard now has three pages: Overview, Diagnostics, and Sessions & Work. The API Shadow page and its documentation are withdrawn until that feature has been tested and refined.
- The dashboard's startup message no longer prints a database path.

## [0.3.0] - 2026-12-17

### Dashboard
- **Rebuilt dashboard.** Overview, Diagnostics, Sessions & Work and API Shadow are a new React app, bundled into the package with zero runtime dependencies.
- **Panels keep their size.** Switching agent, unit or range fades the content across instead of resizing the panel, and the headline figures roll to their new values.
- **Overview fits one screen.** The waste summary, table and "Where it went" ring sit above a separate strip of signals; the table shows at most seven periods, with a dash where an agent did no work.
- **Agent logos in their brand colors** everywhere they appear.
- **Theme switch** spreads the new theme from the button.

### CLI
- `dashboard` moves to the next free port when 8788 is taken, instead of stopping with a stack trace. A port passed with `--port` that is taken ends with a one-line message.
- The `ExperimentalWarning` Node prints for `node:sqlite` no longer appears on every run.
- `usage --compact` wraps fix titles onto a second line at a word break, instead of cutting words off.

## [0.2.1] - 2026-12-15

Initial public release of **Inferencache** (`@inferencache/cache`) under the Apache-2.0 license.

### Highlights
- **Zero-Dependency, Read-Only Local Coding-Agent Diagnostics:** Inspect existing local session transcripts for **Claude Code**, **Codex**, and **Antigravity** on Node.js >= 20 (the optional shadow recorder needs >= 22.13) with zero runtime dependencies, zero hooks, zero `BASE_URL` proxy, and zero telemetry.
- **Local Forensics Dashboard & CLI:**
  - `npx @inferencache/cache dashboard --open` — local web UI (`127.0.0.1:8788/dashboard`) with Overview, Diagnostics, and Sessions & Work views.
  - `npx @inferencache/cache usage [--compact] [--agent claude|codex|antigravity] [--range 24h|7d|30d|3m] [--json]` — terminal and machine-readable audits.
- **Root-Cause Forensics:**
  - TTL-aware prompt cache-break forensics (`5m` vs. `1h` idle expirations, prompt/tool shape mutations, and active misses on warm contexts).
  - Non-cache ("fresh work") vs. cache-read work-split metrics.
  - Unused MCP & tool schema tax estimates on Turn 1.
  - Payload, unpaged whole-file read, and screenshot bloat with bounded downstream re-read amplification.
  - Model thinking vs. tool wait-time splits, recurring tool error clusters & retry spirals, flagship-inherited subagent routing, git-branch spend, hot files, and parse-health / schema-drift diagnostics.
- **Optional Loopback SDK Shadow Recorder (`start` / `report`):** Local pass-through recorder on `127.0.0.1:8787` for direct Anthropic (`/v1/*`) and OpenAI (`/openai/v1/*`) SDK apps (`--hashes-only` supported, `0600` SQLite storage, non-root Docker image on GHCR).
- **Privacy & Security by Default:** Strict zero-`'unsafe-inline'` CSP, loopback-only host/origin checks against DNS rebinding and cross-site fetches, symlink-safe (`lstat` + `O_NOFOLLOW`) bounded log reads, and automatic exclusion of sensitive dotfiles and credential paths.
- **Open-Source R&D Benchmarks (`@inferencache/bench`):** Reproducible semantic-cache benchmark harness covering Quora QQP, LM Arena prompts, adversarial traps, and local ONNX runtimes.

/**
 * Open-core feature catalog for /features.
 *
 * To update on a release: bump FEATURES_CATALOG_VERSION / FEATURES_LAST_UPDATED
 * (match src/app/changelog/page.tsx), then add or edit one object in FEATURES.
 */

export const FEATURES_CATALOG_VERSION = "v0.4.1";
export const FEATURES_LAST_UPDATED = "December 22, 2026";

export type FeatureCategoryId = "forensics" | "dashboard-cli" | "shadow-rd" | "privacy";

export interface FeatureCategory {
  id: FeatureCategoryId;
  label: string;
}

export interface FeatureItem {
  id: string;
  title: string;
  category: FeatureCategoryId;
  /** Plain-English, one sentence: what the feature does. */
  whatItDoes: string;
  /** Plain-English, one sentence: why it matters or when it helps. */
  usefulFor: string;
  /** Full technical breakdown, shown in the Details popover. */
  details: string;
  /** Short technical pills shown at the bottom of the Details popover. */
  specs?: readonly string[];
  /** Internal link to docs or benchmarks. */
  docsHref?: string;
  docsLabel?: string;
  badge?: "New" | "Optional";
  /** Version the feature shipped in. */
  since: string;
  /** CSS color token from globals.css, e.g. var(--lane-ttl). */
  accent: string;
}

export const FEATURE_CATEGORIES: readonly FeatureCategory[] = [
  { id: "forensics", label: "Forensics" },
  { id: "dashboard-cli", label: "Dashboard & CLI" },
  { id: "shadow-rd", label: "R&D" },
  { id: "privacy", label: "Privacy & Safety" },
];

export const FEATURES: readonly FeatureItem[] = [
  // Forensics
  {
    id: "ttl-cache-break",
    title: "TTL cache-break forensics",
    category: "forensics",
    whatItDoes:
      "Detects when a warm prompt cache drops cold and tells you whether an idle timeout or a mid-session change caused it.",
    usefulFor: "Pinpointing why short pauses or prompt edits suddenly wipe out your warm cache.",
    details:
      "Separates 5m and 1h idle TTL expirations from mid-session prompt or tool shape mutations and active misses on warm (>=20k token) contexts. Uses chronological 5m/1h cache-creation buckets for Claude Code and a labeled >=5m idle estimate for Codex and Antigravity.",
    specs: [">=20k warm ctx", "5m / 1h TTL", "Read-only"],
    docsHref: "/docs/diagnostics#idle-cliff",
    since: "v0.2.0",
    accent: "var(--lane-ttl)",
  },
  {
    id: "fresh-vs-cache-read",
    title: "Fresh work vs. cache-read split",
    category: "forensics",
    whatItDoes:
      "Separates fresh input, cold cache writes, and new output from discounted replays of cached context.",
    usefulFor: "Explaining how a 97% cache hit rate can still burn through 5-hour and weekly quotas quickly.",
    details:
      "Normalizes token types at standard API list prices so cold rewrites, fresh generation, and context replay compare on one scale. On flat subscriptions this shows quota drain; on pay-as-you-go API keys it maps directly to spend.",
    specs: ["API list-price math", "Fresh vs. replay"],
    docsHref: "/docs/diagnostics#idle-cliff",
    since: "v0.2.0",
    accent: "var(--lane-route)",
  },
  {
    id: "mcp-schema-tax",
    title: "Unused MCP & tool schema tax",
    category: "forensics",
    whatItDoes:
      "Measures how many tokens attached MCP servers add to the first turn, even when the agent never calls them.",
    usefulFor: "Knowing which idle MCP servers to disable via /mcp so every session starts smaller.",
    details:
      "Conservatively estimates Turn-1 tool-definition overhead from serialized schema bytes (~4 chars/token) and ranks declared MCP servers with zero or near-zero calls across sessions. Does not interfere with Claude Code Tool Search.",
    specs: ["Turn-1 baseline", "~4 chars/token", "/mcp cleanup"],
    docsHref: "/docs/diagnostics#schema-tax",
    since: "v0.2.0",
    accent: "var(--lane-mcp)",
  },
  {
    id: "payload-bloat",
    title: "Payload, whole-file & screenshot bloat",
    category: "forensics",
    whatItDoes:
      "Flags oversized tool outputs, unpaged whole-file reads, and repeated screenshots carried across turns.",
    usefulFor: "Stopping one giant log dump or file read from inflating every follow-up turn in a long session.",
    details:
      "Flags >=16 KB tool outputs, verbose shell dumps, unpaged whole-file reads, and repeated screenshots. Computes downstream re-read amplification capped at the next compaction or reset, and never above the cache-read tokens actually logged.",
    specs: [">=16 KB flagged", "Bounded re-read math"],
    docsHref: "/docs/diagnostics#payload-bloat",
    since: "v0.2.0",
    accent: "var(--lane-bloat)",
  },
  {
    id: "wait-time-split",
    title: "Thinking vs. tool wait-time split",
    category: "forensics",
    whatItDoes: "Splits active session time into model thinking time versus tool execution and streaming time.",
    usefulFor: "Seeing whether slow sessions are held up by long model reasoning or by sluggish local commands.",
    details:
      "Separates model thinking duration from tool streaming and execution on each turn, and excludes >5m user idle gaps so time away from the keyboard does not skew session timings.",
    specs: ["Excludes >5m idle", "Model vs. tool"],
    docsHref: "/docs/diagnostics#wait-routing",
    since: "v0.2.0",
    accent: "var(--lane-sky)",
  },
  {
    id: "retry-spirals",
    title: "Recurring tool errors & retry spirals",
    category: "forensics",
    whatItDoes: "Groups repeated failing tool calls and detects streaks of back-to-back retries.",
    usefulFor: "Catching broken commands or flaky scripts that quietly burn tokens in failure loops.",
    details:
      "Surfaces recurring tool failures, flags >=3x consecutive retry streaks, and calculates the recovery token cost spent climbing out of broken tool loops.",
    specs: [">=3x retry streaks", "Recovery cost"],
    docsHref: "/docs/diagnostics#wait-routing",
    since: "v0.2.0",
    accent: "var(--lane-ttl)",
  },
  {
    id: "subagent-routing",
    title: "Subagent model-routing checks",
    category: "forensics",
    whatItDoes: "Highlights subagents that inherit an expensive flagship model for light, read-only work.",
    usefulFor: "Spotting explore or search subagents that could run on faster, cheaper models.",
    details:
      "Follows subagent parent-child links in local transcripts and flags subagents inheriting flagship models when lighter models such as Flash or Sonnet fit read-only codebase research.",
    specs: ["Parent-child links", "Model routing"],
    docsHref: "/docs/diagnostics#wait-routing",
    since: "v0.2.0",
    accent: "var(--lane-mcp)",
  },
  {
    id: "branches-parse-health",
    title: "Branch spend, hot files & parse health",
    category: "forensics",
    whatItDoes:
      "Ranks your costliest git branches and most re-read files, and checks every transcript for format drift.",
    usefulFor: "Seeing which branches and files drive spend, and trusting the audit when an agent changes its log format.",
    details:
      "Attributes token burn and thinking time to git branches and frequently whole-read workspace files (sensitive dotfiles excluded). Tracks per-tool parse health across every scanned file, surfacing malformed JSONL lines, unrecognized record types, and unpriced models instead of silently dropping events.",
    specs: ["Git branches", "Hot files", "Zero silent drops"],
    docsHref: "/docs/diagnostics#branches-health",
    since: "v0.2.0",
    accent: "var(--lane-route)",
  },

  // Dashboard & CLI
  {
    id: "local-dashboard",
    title: "Local forensics dashboard",
    category: "dashboard-cli",
    whatItDoes: "Opens a self-contained web UI on your machine with Overview, Diagnostics, and Sessions & Work views.",
    usefulFor: "Browsing ranked fixes, context-growth sparklines, and turn-by-turn session history from one command.",
    details:
      "Run npx @inferencache/cache dashboard --open to serve http://localhost:8788/dashboard. Fonts, CSS, and JS are bundled locally. Optional plan-price overrides: --claude-plan-usd, --codex-plan-usd, --antigravity-plan-usd.",
    specs: ["127.0.0.1:8788", "--open", "3 views"],
    docsHref: "/docs/cli",
    since: "v0.2.1",
    accent: "var(--lane-mcp)",
  },
  {
    id: "share-images",
    title: "Share images",
    category: "dashboard-cli",
    whatItDoes: "Turns your own totals into an image sized for a post, with text to go with it.",
    usefulFor: "Showing what your agents did without cropping screenshots or hiding project names.",
    details:
      "The share button in the dashboard's top bar makes images for re-reads, plan value, the worst pause and waste. Copy or download them as PNG. They hold counts only, never project names, paths, sessions or prompts, and nothing is uploaded.",
    specs: ["PNG", "Counts only", "No upload"],
    docsHref: "/docs/cli",
    since: "v0.4.0",
    accent: "var(--lane-sky)",
  },
  {
    id: "cli-audits",
    title: "Terminal & JSON CLI audits",
    category: "dashboard-cli",
    whatItDoes: "Runs a quick terminal audit, or prints structured JSON, straight from npx with nothing to install.",
    usefulFor: "Checking 24 hours to 3 months of agent usage in seconds, or piping diagnostics into your own scripts.",
    details:
      "npx @inferencache/cache usage supports --compact (78-column summary card), --agent claude|codex|antigravity, --range 24h|7d|30d|3m, and --json for machine-readable stdout including parse-health diagnostics. Runs on Node.js >=20 with zero runtime dependencies.",
    specs: ["0 runtime deps", "Node >= 20", "--compact / --json"],
    docsHref: "/docs/cli",
    since: "v0.2.1",
    accent: "var(--lane-route)",
  },
  {
    id: "log-discovery",
    title: "Multi-agent log auto-discovery",
    category: "dashboard-cli",
    whatItDoes: "Finds and reads the local transcripts Claude Code, Codex, and Antigravity already write to disk.",
    usefulFor: "Auditing all three coding agents in one place without plugins, hooks, or custom log exporters.",
    details:
      "Reads ~/.claude/projects (plus plan tier fields in ~/.claude.json), ~/.codex/sessions and ~/.codex/archived_sessions (including 5-hour and weekly quota bars), and ~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl, skipping transcript_full.jsonl, browser_sandbox/, and scratch/. Override paths with CLAUDE_CONFIG_DIR, CODEX_HOME, and ANTIGRAVITY_HOME.",
    specs: ["Claude Code", "Codex", "Antigravity"],
    docsHref: "/docs/diagnostics",
    since: "v0.2.0",
    accent: "var(--lane-sky)",
  },

  // R&D
  {
    id: "semantic-cache-bench",
    title: "Open-source semantic-cache benchmarks",
    category: "shadow-rd",
    whatItDoes:
      "Includes a reproducible benchmark suite that tests similarity-based semantic caching on real prompts and edge-case traps.",
    usefulFor: "Checking on your own hardware why naive semantic caches fail on negations, numbers, and stateful prompts.",
    details:
      "Lives in the repo as packages/bench under Apache-2.0, with reproducible sweeps across 40,430 Quora QQP pairs, 63,796 LM Arena prompts, 2,902 adversarial traps, 500K-vector HNSW recall and latency tests, and local ONNX runtimes (CPU, Core ML, CUDA, DirectML, WebGPU).",
    specs: ["packages/bench", "40.4K QQP", "2,902 traps"],
    docsHref: "/benchmarks",
    docsLabel: "Explore benchmarks",
    since: "v0.2.1",
    accent: "var(--lane-sky)",
  },

  // Privacy & Safety
  {
    id: "read-only-architecture",
    title: "Zero-hook, read-only architecture",
    category: "privacy",
    whatItDoes:
      "Reads transcripts already saved on disk without proxying requests, hooking shells, or rewriting outputs.",
    usefulFor:
      "Getting lossless diagnostics with no added latency, and staying compatible with Claude Code Tool Search and Remote Control.",
    details:
      "Never sits in your coding agent's request path, never truncates or mutates CLI output behind the model's back, and sends no telemetry or uploads off your machine. Apache-2.0 and free to run locally.",
    specs: ["0 hooks", "0 proxy", "0 telemetry"],
    docsHref: "/docs/privacy",
    since: "v0.2.0",
    accent: "var(--lane-route)",
  },
  {
    id: "local-hardening",
    title: "Loopback, symlink & credential hardening",
    category: "privacy",
    whatItDoes:
      "Keeps local servers on loopback and leaves symlinks, secrets, and sensitive dotfiles out of every scan.",
    usefulFor: "Running the local dashboard without exposing logs to other websites or pulling credentials into diagnostics.",
    details:
      "Binds to 127.0.0.1 by default, rejects non-loopback Host headers and cross-site fetches (DNS-rebinding guard), and serves a strict CSP (script-src 'self'; style-src 'self'; frame-ancestors 'none') with X-Frame-Options: DENY. Ignores symlinks (lstat + O_NOFOLLOW), caps line and config reads, and excludes .env* (except templates), .ssh/, .aws/, and private keys.",
    specs: ["Strict CSP", "O_NOFOLLOW", "DNS-rebinding guard"],
    docsHref: "/docs/privacy",
    since: "v0.2.1",
    accent: "var(--lane-mcp)",
  },
];

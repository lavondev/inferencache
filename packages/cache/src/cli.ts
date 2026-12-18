#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createServer } from "node:http";
import { listenOn } from "./listen.ts";
import {
  filterUsageByAgent,
  formatUsageCompact,
  openBrowserUrl,
  parseAgentFlag,
} from "./cli-format.ts";
import { DASHBOARD_PATH, handleInternal, isInternalPath, isLocalHost, type DashboardStore } from "./dashboard.ts";
import { parseRange, RANGES } from "./dashboard-data.ts";
import { formatUsage, loadUsage, parsePlanUsd, planPricesFromEnv, type UsageOptions } from "./usage.ts";

// node:sqlite prints an ExperimentalWarning on Node 22 to 24. It says nothing to someone reading their own logs, and it
// would sit at the top of every run, so it is left out. Every other warning still prints.
function emptyDashboardStore(path: string): DashboardStore {
  return { path, all: () => [] };
}

const HELP = `inferencache: read-only local diagnostics for Claude Code, Codex, and Antigravity.

Audits the session logs your coding agents already keep on disk: API-equivalent value, prompt-cache
breaks, fresh vs. cached work, payload bloat, unused MCP schemas, wait time, retry loops, and subagent
model routing. No proxy, no hooks, and nothing leaves your machine.

Usage
  inferencache dashboard [--open] [--port 8788] [--host 127.0.0.1]
                         [--claude-plan-usd N] [--codex-plan-usd N] [--antigravity-plan-usd N]
  inferencache usage     [--compact] [--agent claude|codex|antigravity] [--range 7d] [--json]
                         [--claude-plan-usd N] [--codex-plan-usd N] [--antigravity-plan-usd N]

Commands
  dashboard              Serve the local web UI at http://localhost:8788/dashboard (add --open to launch)
  usage                  Print the audit in your terminal (add --compact for a 78-column card)
  Reads: ~/.claude/projects, ~/.codex/sessions, and ~/.gemini/antigravity/brain (transcript.jsonl only).

Options
  --open                 Open the dashboard in your default browser on startup
  --port                 Dashboard port (default 8788; without --port, the next free port is used if taken)
  --host                 Bind address (default 127.0.0.1, or INFERENCACHE_HOST)
  --compact              Print the 78-column card for usage (ignored with --json)
  --agent                Scope usage to one agent: claude, codex, or antigravity
  --range                Time window for usage: 24h, 7d, 30d, or 3m (default 7d)
  --json                 Print usage as JSON
  --claude-plan-usd      Override Claude monthly plan price in USD (or INFERENCACHE_CLAUDE_PLAN_USD)
  --codex-plan-usd       Override Codex/ChatGPT monthly plan price (or INFERENCACHE_CODEX_PLAN_USD)
  --antigravity-plan-usd Set Antigravity/Google AI monthly plan price (or INFERENCACHE_ANTIGRAVITY_PLAN_USD)

Notes
  * API-equivalent values use standard list prices; they are not your subscription bill.
  * Nothing leaves your machine. Schema tokens use ~4 chars/token; payload amplification is bounded.
`;

const OPTIONS = {
    port: { type: "string" },
    host: { type: "string" },
    json: { type: "boolean", default: false },
    compact: { type: "boolean", default: false },
    agent: { type: "string" },
    open: { type: "boolean", default: false },
    range: { type: "string" },
    "claude-plan-usd": { type: "string" },
    "codex-plan-usd": { type: "string" },
    "antigravity-plan-usd": { type: "string" },
    help: { type: "boolean", short: "h", default: false },
} as const;

/** The parsed command line; an unknown or malformed flag ends with a one-line message and the help, not a stack trace. */
function parseCommandLine() {
  try {
    return parseArgs({ allowPositionals: true, options: OPTIONS });
  } catch (err) {
    process.stderr.write(`inferencache: ${(err as Error).message}\n\n${HELP}`);
    process.exit(1);
  }
}
const { values, positionals } = parseCommandLine();

const command = positionals[0] ?? "help";
const host = values.host ?? process.env["INFERENCACHE_HOST"] ?? "127.0.0.1";

function parsePort(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!/^\d{1,5}$/.test(trimmed)) {
    process.stderr.write(`--port must be an integer between 1 and 65535. Got: ${raw}\n`);
    process.exit(1);
  }
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    process.stderr.write(`--port must be an integer between 1 and 65535. Got: ${raw}\n`);
    process.exit(1);
  }
  return port;
}

/** Plan prices from the flags, else the environment. Exits on a price that isn't a number. */
function usageOptions(): UsageOptions {
  const options: UsageOptions = planPricesFromEnv();
  for (const [flag, key] of [
    ["claude-plan-usd", "claudePlanUsd"],
    ["codex-plan-usd", "codexPlanUsd"],
    ["antigravity-plan-usd", "antigravityPlanUsd"],
  ] as const) {
    const given = values[flag];
    if (given === undefined) continue;
    const usd = parsePlanUsd(given);
    if (usd === null) {
      process.stderr.write(`--${flag} takes a monthly price in dollars, such as 100. Got: ${given}\n`);
      process.exit(1);
    }
    options[key] = usd;
  }
  return options;
}

if (values.help || command === "help") {
  process.stdout.write(HELP);
} else if (command === "usage") {
  const agent = parseAgentFlag(values.agent);
  if (agent === "invalid") {
    process.stderr.write(`--agent takes claude, codex, or antigravity. Got: ${values.agent}\n`);
    process.exit(1);
  }
  if (values.range !== undefined && !Object.hasOwn(RANGES, values.range)) {
    process.stderr.write(`--range takes ${Object.keys(RANGES).join(", ")}. Got: ${values.range}\n`);
    process.exitCode = 1;
  } else {
    const rawData = await loadUsage(parseRange(values.range), { ...usageOptions(), ...(agent ? { agent } : {}) });
    const data = agent ? filterUsageByAgent(rawData, agent) : rawData;
    const output = values.json
      ? JSON.stringify(data, null, 2)
      : values.compact
        ? formatUsageCompact(data)
        : formatUsage(data);
    process.stdout.write(`${output}\n`);
  }
} else if (command === "dashboard") {
  const port = parsePort(values.port, 8788);
  // The dashboard reads agent logs only; it opens no database and writes nothing to disk.
  const store: DashboardStore = emptyDashboardStore("");
  const usage = usageOptions();
  const server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/" || isInternalPath(url)) {
      if (url === "/") {
        if (!isLocalHost(req.headers.host)) {
          res.writeHead(403, { "content-type": "application/json", "x-content-type-options": "nosniff" });
          res.end(JSON.stringify({ error: "inferencache: these pages only answer at localhost or 127.0.0.1" }));
          return;
        }
        res.writeHead(302, { location: DASHBOARD_PATH, "content-length": "0", "cache-control": "no-store" });
        res.end();
        return;
      }
      handleInternal(req, res, store, { proxy: false }, usage);
      return;
    }
    res.writeHead(404, { "content-type": "text/plain", "x-content-type-options": "nosniff" });
    res.end("inferencache dashboard: this server only shows the dashboard. It does not proxy requests.\n");
  });
  listenOn(server, port, host, values.port !== undefined, (port) => {
    const dashboardUrl = `http://localhost:${port}${DASHBOARD_PATH}`;
    process.stdout.write(
      [
        "inferencache dashboard (zero-proxy local log reader)",
        `URL:   ${dashboardUrl}`,
        "",
        "Reading local transcripts from ~/.claude/projects, ~/.gemini/antigravity/brain, and ~/.codex/sessions.",
        "Nothing leaves your machine. Press Ctrl+C to stop.",
        "",
      ].join("\n"),
    );
    if (values.open) {
      openBrowserUrl(dashboardUrl);
    }
  });
  const stop = (): void => {
    server.close(() => {
      process.exit(0);
    });
    server.closeAllConnections();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} else {
  process.stderr.write(`Unknown command: ${command}\n\n${HELP}`);
  process.exitCode = 1;
}

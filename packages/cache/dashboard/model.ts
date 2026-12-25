import type { DashboardData, RangeKey } from "../src/dashboard-data";
import type { PayloadBloatSummary } from "../src/diagnostics/payload-bloat";
import type { ErrorCategory } from "../src/diagnostics/friction-routing";
import type { TimelineUnit } from "../src/report";
import type { ActivitySlice, Tool, UsageData } from "../src/usage";
import type { Finding, FindingKind, Insights } from "../src/usage-insights";

// The API Shadow page waits until the shadow recorder is tested; its view stays in shadow.tsx, unrouted.
export type PageKey = "overview" | "diagnostics" | "work";
export type AgentFilter = Tool | "all";
export type DiagCategory = "cache" | "schema" | "payloads" | "wait" | "friction";

export const PAGE_STORAGE_KEY = "inferencache.page";
export const RANGE_STORAGE_KEY = "inferencache.range";
export const AGENT_STORAGE_KEY = "inferencache.agent";
export const THEME_STORAGE_KEY = "inferencache.theme";
export const UNIT_STORAGE_KEY = "inferencache.unit";

/** What usage and waste are counted in. Tokens are what a subscription spends; dollars are the same work at API list prices. */
export type Unit = "tokens" | "usd";
export const VALID_UNITS: readonly Unit[] = ["tokens", "usd"];

export const VALID_PAGES: readonly PageKey[] = ["overview", "diagnostics", "work"];
export const VALID_RANGES: readonly RangeKey[] = ["24h", "7d", "30d", "3m"];
export const VALID_AGENTS: readonly AgentFilter[] = ["all", "claude", "codex", "antigravity"];
export const TOOLS: readonly Tool[] = ["claude", "codex", "antigravity"];

export const PAGE_META: Record<PageKey, { navLabel: string; shortLabel: string; keywords: string[] }> = {
  overview: { navLabel: "Overview", shortLabel: "Overview", keywords: ["waste", "findings", "quota"] },
  diagnostics: {
    navLabel: "Diagnostics",
    shortLabel: "Diagnostics",
    keywords: ["fixes", "cache breaks", "mcp", "payloads", "errors", "AGENTS.md"],
  },
  work: {
    navLabel: "Sessions & Work",
    shortLabel: "Sessions",
    keywords: ["sessions", "branches", "files", "projects", "models"],
  },
};

export const RANGE_META: Record<
  RangeKey,
  { label: string; short: string; within: string; before: string; unit: TimelineUnit }
> = {
  "24h": {
    label: "Last 24 hours",
    short: "24h",
    within: "the last 24 hours",
    before: "the 24 hours before",
    unit: "hour",
  },
  "7d": {
    label: "Last 7 days",
    short: "7d",
    within: "the last 7 days",
    before: "the 7 days before",
    unit: "day",
  },
  "30d": {
    label: "Last 30 days",
    short: "30d",
    within: "the last 30 days",
    before: "the 30 days before",
    unit: "day",
  },
  "3m": {
    label: "Last 3 months",
    short: "3m",
    within: "the last 3 months",
    before: "the 3 months before",
    unit: "week",
  },
};

export const TOOL_META: Record<Tool, { name: string; noun: [string, string] }> = {
  claude: { name: "Claude Code", noun: ["reply", "replies"] },
  codex: { name: "Codex", noun: ["response", "responses"] },
  antigravity: { name: "Antigravity", noun: ["turn", "turns"] },
};

export const KIND_ORDER: readonly FindingKind[] = ["waste", "lever", "value", "info"];
export const KIND_LABEL: Record<FindingKind, string> = {
  waste: "Costing you",
  lever: "Worth changing",
  value: "Working for you",
  info: "Good to know",
};

export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export const ERR_CAT: Record<ErrorCategory, string> = {
  exit_nonzero: "Non-zero exit",
  permission_denied: "Permission or sandbox",
  mcp_error: "MCP tool error",
  not_found: "Missing file or binary",
  timeout: "Timeout",
  other: "Other",
};

export const SHADOW_REASONS: Record<string, string> = {
  tool_use: "The model called a tool",
  tool_result: "Continues after a tool ran",
  error_status: "The provider returned an error",
  upstream_error: "Couldn't reach the provider",
  aborted: "Stopped before the answer finished",
  other_endpoint: "Not a chat request (listing models, counting tokens…)",
  max_tokens: "Answer cut off at the length limit",
  refusal: "The model declined",
  pause: "The model paused mid-turn",
  error: "The stream ended in an error",
  unknown: "More than one answer, or an unclear ending",
  no_text: "The answer had no text",
  too_large: "Answer too large to analyze",
  not_json: "The request couldn't be read",
};

export const SHADOW_ERROR_REASONS = new Set(["error_status", "upstream_error", "error"]);

export interface FindingTarget {
  page: PageKey;
  category?: DiagCategory;
  sectionId?: string;
}

/** Where a finding's evidence lives, from the end of its id ("claude-cache-breaks" → cache breaks). */
const TARGET_BY_SUFFIX: readonly (readonly [string, FindingTarget])[] = [
  ["-schema-tax", { page: "diagnostics", category: "schema", sectionId: "evidence" }],
  ["-cache-breaks", { page: "diagnostics", category: "cache", sectionId: "evidence" }],
  ["-cache", { page: "diagnostics", category: "cache", sectionId: "evidence" }],
  ["-tool-bloat", { page: "diagnostics", category: "payloads", sectionId: "evidence" }],
  ["-payload-bloat", { page: "diagnostics", category: "payloads", sectionId: "evidence" }],
  ["-wait-time", { page: "diagnostics", category: "wait", sectionId: "evidence" }],
  ["-subagent-routing", { page: "diagnostics", category: "wait", sectionId: "evidence" }],
  ["-subagents", { page: "diagnostics", category: "wait", sectionId: "evidence" }],
  ["-error-clusters", { page: "diagnostics", category: "friction", sectionId: "evidence" }],
  ["-context", { page: "work", sectionId: "sessions" }],
  ["-model-mix", { page: "work", sectionId: "models" }],
  ["-rhythm", { page: "work", sectionId: "hours" }],
  ["-pace", { page: "overview", sectionId: "agents" }],
  ["-plan", { page: "overview", sectionId: "agents" }],
];

export function targetForFinding(id: string): FindingTarget | null {
  return TARGET_BY_SUFFIX.find(([suffix]) => id.endsWith(suffix))?.[1] ?? null;
}

/** A finding as the dashboard shows it: its figure in the unit picked, and the amount it is ranked by. */
export interface ShownFinding extends Finding {
  /** The figure the engine wrote, which the title may repeat. */
  usdFigure: string;
  /** What the finding wastes in the unit shown, for ranking. 0 when it is not waste. */
  amount: number;
}

/** The finding's title without the dollar figure already shown beside it, and without the shorthand. */
export function findingTitle(f: Finding | ShownFinding): string {
  const figure = ("usdFigure" in f ? f.usdFigure : f.figure).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return f.title
    .replace(new RegExp(`\\s*(?:·\\s*|\\()${figure}[^)]*\\)?`), "")
    .replace(/\s*\(\$[\d,.]+ recovery\)$/, "")
    .replace(/, adding \$[\d,.]+ in re-reads$/, "")
    .replace(/were idle pauses \(≥5m est\.\)/, "followed a pause of over 5 minutes")
    .replace(/were ≥1h idle pauses/, "followed a pause of over an hour")
    .replace(/were ≥5m idle pauses/, "followed a pause of over 5 minutes")
    .replace(/were idle TTL expirations \(5m\/1h\)/, "followed a long pause")
    .replace(/\bjumbo\b/, "oversized")
    .replace(/\bJumbo\b/, "Oversized")
    .trim();
}

/** What the figure counts, said so that it adds something to the title. */
export function findingNote(f: Finding): string {
  if (f.id.endsWith("-cache-breaks")) return "for context sent again at full price";
  if (f.id.endsWith("-payload-bloat")) return "tokens sent again on later turns";
  const declared = /^of ([\d.]+) declared tools unused$/.exec(f.figureNote);
  if (declared) return `of about ${Math.round(Number(declared[1]))} tools loaded each session`;
  return f.figureNote.replace(" & ", " and ");
}

const dollars = (f: Finding): number => Number(/^\$([\d,.]+)/.exec(f.figure)?.[1]?.replace(/,/g, "") ?? 0);

/** Error recovery is part of the Overview's waste figure, so its findings are listed as waste too. */
export const findingKind = (f: Finding | ShownFinding): FindingKind =>
  f.id.endsWith("-error-clusters") && ("amount" in f ? f.amount : dollars(f)) > 0 ? "waste" : f.kind;

/** What the cache breaks inside recovery turns cost: waste the report lists under both breaks and failed calls. */
export const sharedWaste = (data: UsageData, agent: AgentFilter, unit: Unit = "usd"): number =>
  data.insights.cacheHealth
    .filter((c) => matchesAgent(c.tool, agent))
    .reduce((a, c) => a + (unit === "usd" ? c.breakCostInRecoveryUsd : c.breakTokensInRecovery), 0);

/**
 * The findings with each wasted dollar or token counted once, under cache breaks, so they add up to the headline. The
 * figures the engine wrote in dollars are rewritten in tokens when tokens are shown.
 */
export function countOnce(data: UsageData, unit: Unit = "usd"): ShownFinding[] {
  const ins = data.insights;
  return ins.findings.map((f) => {
    const shown: ShownFinding = { ...f, usdFigure: f.figure, amount: 0 };
    const priced = dollars(f) > 0;
    if (f.id.endsWith("-error-clusters") && priced) {
      const err = ins.errorClusters.byTool.find((e) => e.tool === f.tool);
      const usdLeft = Math.max(0, dollars(f) - sharedWaste(data, f.tool));
      const tokLeft = Math.max(0, (err?.recoveryTokens ?? 0) - sharedWaste(data, f.tool, "tokens"));
      shown.amount = unit === "usd" ? usdLeft : tokLeft;
      shown.figure = unit === "usd" ? usd(usdLeft) : compact(tokLeft);
    } else if (f.id.endsWith("-cache-breaks")) {
      const tok = ins.cacheHealth.find((c) => c.tool === f.tool)?.breakTokens ?? 0;
      shown.amount = unit === "usd" ? dollars(f) : tok;
      if (unit === "tokens" && priced) shown.figure = compact(tok);
    } else if (f.id.endsWith("-subagents") && unit === "tokens" && priced) {
      const sub = ins.subagents.find((x) => x.tool === f.tool);
      if (sub) shown.figure = compact(sub.tokens);
    } else if (f.kind === "waste") {
      shown.amount = dollars(f);
    }
    return shown;
  });
}

/** Waste first, the largest of it on top; then the rest in the order the engine ranked them. */
export function rankFindings(findings: readonly ShownFinding[]): ShownFinding[] {
  return KIND_ORDER.flatMap((kind) => {
    const group = findings.filter((f) => findingKind(f) === kind);
    return kind === "waste" ? group.sort((a, b) => b.amount - a.amount) : group;
  });
}

// ---- storage & route -----------------------------------------------------------------------------------------------

export function safeGetStorage(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

export function safeSetStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    // Ignore storage failures in private browsing.
  }
}

export function normalizePage(raw: string | null | undefined): PageKey | null {
  if (raw === "usage") return "overview";
  return raw && (VALID_PAGES as readonly string[]).includes(raw) ? (raw as PageKey) : null;
}

export function normalizeRange(raw: string | null | undefined): RangeKey | null {
  return raw && (VALID_RANGES as readonly string[]).includes(raw) ? (raw as RangeKey) : null;
}

export function normalizeAgent(raw: string | null | undefined): AgentFilter | null {
  return raw && (VALID_AGENTS as readonly string[]).includes(raw) ? (raw as AgentFilter) : null;
}

export interface Route {
  page: PageKey;
  range: RangeKey;
  agent: AgentFilter;
}

/** The address wins, then what was last open, then the defaults. */
export function readRoute(): Route {
  if (typeof location === "undefined") return { page: "overview", range: "7d", agent: "all" };
  const params = new URLSearchParams(location.search);
  return {
    page: normalizePage(params.get("page")) ?? normalizePage(safeGetStorage(PAGE_STORAGE_KEY)) ?? "overview",
    range: normalizeRange(params.get("range")) ?? normalizeRange(safeGetStorage(RANGE_STORAGE_KEY)) ?? "7d",
    agent: normalizeAgent(params.get("agent")) ?? normalizeAgent(safeGetStorage(AGENT_STORAGE_KEY)) ?? "all",
  };
}

/** The query string for a view, so nav items are real links. */
export function routeSearch({ page, range, agent }: Route): string {
  const params = new URLSearchParams({ page, range });
  if (agent !== "all") params.set("agent", agent);
  return `?${params}`;
}

/** Puts the view in the address. A change of page is a step Back can undo; a filter change is not. */
export function syncRoute(route: Route): void {
  if (typeof location === "undefined" || typeof history === "undefined") return;
  const next = routeSearch(route);
  if (next === location.search) return;
  const before = normalizePage(new URLSearchParams(location.search).get("page"));
  if (before && before !== route.page) history.pushState(null, "", next);
  else history.replaceState(null, "", next);
}

// ---- formatting ----------------------------------------------------------------------------------------------------

const nf = new Intl.NumberFormat("en-US");
const dayFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
const hourFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const hourTickFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
export const clockFmt = hourFmt;

export const int = (n: number): string => nf.format(Math.round(n));
export const plural = (n: number, [one, many]: readonly [string, string]): string =>
  `${int(n)} ${n === 1 ? one : many}`;

export function usd(n: number): string {
  if (n === 0) return "$0.00";
  if (Math.abs(n) < 0.01) return `$${n.toFixed(4)}`;
  if (Math.abs(n) < 1000) return `$${n.toFixed(2)}`;
  return `$${nf.format(Math.round(n))}`;
}

export function money(n: number): string {
  if (n === 0) return "$0";
  if (Math.abs(n) < 0.01) return `$${n.toFixed(4)}`;
  if (Math.abs(n) < 100) return `$${n.toFixed(2)}`;
  return `$${nf.format(Math.round(n))}`;
}

export function price(n: number): string {
  return Number.isInteger(n) ? `$${nf.format(n)}` : usd(n);
}

export function compact(n: number): string {
  if (n < 1000) return int(n);
  for (const [size, suffix] of [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "k"],
  ] as const) {
    if (n >= size) {
      const v = n / size;
      return `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, "")}${suffix}`;
    }
  }
  return int(n);
}

/** A count of tokens for a sentence: "1.2M tokens". */
export const tokens = (n: number): string => `${compact(n)} ${Math.round(n) === 1 ? "token" : "tokens"}`;

/** Picks and formats usage in the unit shown. */
export interface Measure {
  unit: Unit;
  /** The figure for this unit out of the pair. */
  pick: (usd: number, tokens: number) => number;
  /** A figure already in this unit, short enough for a table cell: "1.2M" or "$1.23". */
  short: (n: number) => string;
  /** A figure already in this unit, for a sentence: "1.2M tokens" or "$1.23". */
  text: (n: number) => string;
  /** The activity-slice fields that hold work and waste in this unit. */
  workField: "valueUsd" | "tokens";
  wasteField: "wasteUsd" | "wasteTokens";
}

export function measureFor(unit: Unit): Measure {
  return unit === "usd"
    ? { unit, pick: (u) => u, short: usd, text: usd, workField: "valueUsd", wasteField: "wasteUsd" }
    : { unit, pick: (_u, t) => t, short: compact, text: tokens, workField: "tokens", wasteField: "wasteTokens" };
}

export function pct(part: number, whole: number): string {
  return whole > 0 ? `${((100 * part) / whole).toFixed(part === whole || part === 0 ? 0 : 1)}%` : "–";
}

export function fmtSharePct(part: number, whole: number): string {
  if (!(whole > 0)) return "–";
  const p = (100 * part) / whole;
  if (p === 0) return "0%";
  if (p < 0.1) return "<0.1%";
  if (p < 10) return `${p.toFixed(1).replace(/\.0$/, "")}%`;
  return `${Math.round(p)}%`;
}

export function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  if (totalSec < 600) {
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }
  const totalMin = Math.round(ms / 60_000);
  if (totalMin < 60) return `${totalMin}m`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

export function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1000) return `${Math.round(bytes)} B`;
  for (const [size, unit] of [
    [1e9, "GB"],
    [1e6, "MB"],
    [1e3, "KB"],
  ] as const) {
    if (bytes >= size) {
      const v = bytes / size;
      return `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, "")} ${unit}`;
    }
  }
  return `${Math.round(bytes)} B`;
}

export function sameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

export const when = (ts: number): string =>
  sameDay(ts, Date.now()) ? hourFmt.format(ts) : `${weekdayFmt.format(ts)}, ${hourFmt.format(ts)}`;
export const shortDay = (ts: number): string => dayFmt.format(ts);
export const baseName = (path: string): string => path.split(/[/\\]/).filter(Boolean).pop() ?? path;
export const hourName = (hr: number): string => hourTickFmt.format(new Date(2026, 0, 5, ((hr % 24) + 24) % 24));
export const providerName = (p: string): string => (p === "openai" ? "OpenAI" : p === "anthropic" ? "Anthropic" : p);

export function bucketTitle(start: number, unit: TimelineUnit): string {
  if (unit === "hour") return `${dayFmt.format(start)}, ${hourFmt.format(start)}`;
  if (unit === "week") return `Week of ${dayFmt.format(start)}`;
  return weekdayFmt.format(start);
}

export function axisLabel(start: number, unit: TimelineUnit, first = false): string {
  if (unit !== "hour") return dayFmt.format(start);
  return new Date(start).getHours() === 0 || first
    ? `${dayFmt.format(start)}, ${hourTickFmt.format(start)}`
    : hourTickFmt.format(start);
}

export function modelLabel(model: string | null): string {
  if (!model) return "–";
  const m = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(model);
  if (m && m[1] && m[2] && m[3]) {
    return `${m[1][0]?.toUpperCase() ?? ""}${m[1].slice(1)} ${m[2]}.${m[3]}`;
  }
  const g = /^gemini-(\d+(?:\.\d+)?)-(carbon|neon|hydrogen|pro|flash-lite|flash)(?:-|$)/i.exec(model);
  if (g && g[1] && g[2]) {
    const tier =
      g[2].toLowerCase() === "flash-lite"
        ? "Flash-Lite"
        : `${g[2][0]?.toUpperCase() ?? ""}${g[2].slice(1).toLowerCase()}`;
    return `Gemini ${g[1]} ${tier}`;
  }
  return model;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
/** claude.ai connectors are logged by id; the first block is enough to tell them apart. */
export const serverLabel = (server: string): string =>
  UUID.test(server) ? `Connector ${server.slice(0, 8)}` : server;

const NUMBER_WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
export const numberWord = (n: number): string => NUMBER_WORDS[n] ?? int(n);

export const shortProject = (project: string): string => baseName(project) || project;

export function periodText(p: { from: number; to: number }, unit: TimelineUnit): string {
  if (!(p.to > p.from)) return "the period before";
  if (unit === "hour") {
    return `${dayFmt.format(p.from)}, ${hourFmt.format(p.from)} – ${dayFmt.format(p.to)}, ${hourFmt.format(p.to)}`;
  }
  return `${dayFmt.format(p.from)} – ${dayFmt.format(p.to - 1)}`;
}

export function changeDelta(
  cur: number,
  prev: number,
  abs: (v: number) => string,
  before: string,
  neutral = false
): { tone: "up" | "down" | "flat"; text: string; note: string } {
  if (!(prev > 0)) {
    if (!(cur > 0)) return { tone: "flat", text: "No change", note: `from ${before}` };
    return { tone: neutral ? "flat" : "up", text: `+${abs(cur)}`, note: `vs none in ${before}` };
  }
  const p = ((cur - prev) / prev) * 100;
  if (Math.abs(p) < 0.05) return { tone: "flat", text: "No change", note: `from ${before}` };
  const digits = Math.abs(p) >= 100 ? 0 : 1;
  return {
    tone: neutral ? "flat" : p > 0 ? "up" : "down",
    text: `${p > 0 ? "+" : "−"}${Math.abs(p).toFixed(digits)}%`,
    note: `vs ${before}`,
  };
}

// ---- empty baselines & scoping -------------------------------------------------------------------------------------

export function noUsage(range: RangeKey): UsageData {
  const r = RANGE_META[range];
  const emptyReads = () => ({
    total: 0,
    wholeFile: 0,
    wholeFileShare: 0,
    repeated: 0,
    media: { total: 0, wholeFile: 0, wholeFileShare: 0, repeated: 0, bytes: 0 },
    code: { total: 0, wholeFile: 0, wholeFileShare: 0, repeated: 0, bytes: 0 },
    topRepeated: [],
  });
  const emptyTool = (key: Tool) => ({
    tool: key,
    name: TOOL_META[key].name,
    found: false,
    dirs: [],
    files: 0,
    totals: { events: 0, sessions: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, valueUsd: 0, unpricedEvents: 0 },
    plan: null,
    last30Usd: 0,
    multiple: null,
    since: null,
    windows: [],
    lastTs: null,
  });
  const insights: Insights = {
    findings: [],
    rhythm: DAYS.map(() => new Array<number>(24).fill(0)),
    rhythmTokens: DAYS.map(() => new Array<number>(24).fill(0)),
    windows: [],
    sessions: [],
    cacheHealth: [],
    cacheForensics: [],
    toolBloat: [],
    subagents: [],
    payloadBloat: {
      jumboThresholdBytes: 16_000,
      totalCalls: 0,
      totalBytes: 0,
      jumboCount: 0,
      jumboBytes: 0,
      amplifiedTokens: 0,
      mediaAttachments: 0,
      truncatedOutputs: 0,
      truncatedBytes: 0,
      byAgent: [],
      byTool: [],
      fileReads: emptyReads(),
      topPayloads: [],
    },
    schemaTax: { claude: null, antigravity: null },
    waitTime: { totalMs: 0, thinkingMs: 0, toolStreamMs: 0, toolExecMs: 0, byTool: [], byModel: [], topSessions: [] },
    byBranch: [],
    hotFiles: [],
    errorClusters: { clusters: [], byTool: [], retryStreaks: [], totalErrors: 0, totalRecoveryTurns: 0, totalRecoveryUsd: 0, totalRecoveryTokens: 0 },
    subagentRouting: {
      antigravityLaunches: {
        total: 0,
        inheritCount: 0,
        flashCount: 0,
        flashLiteCount: 0,
        proCount: 0,
        otherCount: 0,
        inheritShare: 0,
        byModel: [],
        byTypeName: [],
      },
      claudeSubagents: { sessions: 0, events: 0, tokens: 0, valueUsd: 0, flagshipShare: 0, byModel: [] },
      byTool: [],
    },
  };
  return {
    mode: "subscriptions",
    generatedAt: 0,
    range: { key: range, label: r.label, unit: r.unit, from: 0, to: 0 },
    tools: [emptyTool("claude"), emptyTool("codex"), emptyTool("antigravity")],
    timeline: { unit: r.unit, buckets: [], activity: [] },
    byProject: [],
    byModel: [],
    insights,
  };
}

export function noData(range: RangeKey): DashboardData {
  const r = RANGE_META[range];
  return {
    mode: "shadow",
    proxy: false,
    storeText: null,
    proxyUrl: null,
    db: "",
    range: { key: range, label: r.label, unit: r.unit, from: 0, to: 0 },
    previous: { from: 0, to: 0, requests: 0, eligible: 0, costUsd: 0, hits: 0, savedUsd: 0, savedMs: 0 },
    loggedRequests: 0,
    recent: [],
    report: {
      generatedAt: "",
      firstTs: null,
      lastTs: null,
      days: 0,
      totals: { requests: 0, eligible: 0, costUsd: 0, unpricedRequests: 0 },
      exact: { hits: 0, savedUsd: 0, savedMs: 0, unpriced: 0, sameAnswer: 0 },
      normalized: { hits: 0, savedUsd: 0, savedMs: 0, unpriced: 0 },
      nearRepeats: { hits: 0, savedUsd: 0, savedMs: 0, unpriced: 0, textAvailable: true },
      ineligible: [],
      byModel: [],
      timeline: { unit: r.unit, buckets: [] },
    },
  };
}

export function activeAgentFor(data: UsageData, requested: AgentFilter, known: boolean): AgentFilter {
  if (!known) return "all";
  const found = data.tools.filter((t) => t.found);
  if (found.length < 2) return "all";
  return requested !== "all" && found.some((t) => t.tool === requested) ? requested : "all";
}

export function matchesAgent(tool: Tool, active: AgentFilter): boolean {
  return active === "all" || tool === active;
}

export function isUnpriced(data: UsageData, tool: Tool): boolean {
  const t = data.tools.find((x) => x.tool === tool)?.totals;
  return Boolean(t && t.events > 0 && t.unpricedEvents === t.events);
}

export function activePayloadStats(
  pb: PayloadBloatSummary,
  active: AgentFilter
): Pick<
  PayloadBloatSummary,
  | "totalCalls"
  | "totalBytes"
  | "jumboCount"
  | "jumboBytes"
  | "amplifiedTokens"
  | "mediaAttachments"
  | "truncatedOutputs"
  | "truncatedBytes"
  | "fileReads"
> {
  if (active === "all") return pb;
  const found = pb.byAgent.find((x) => x.tool === active);
  return (
    found ?? {
      totalCalls: 0,
      totalBytes: 0,
      jumboCount: 0,
      jumboBytes: 0,
      amplifiedTokens: 0,
      mediaAttachments: 0,
      truncatedOutputs: 0,
      truncatedBytes: 0,
      fileReads: {
        total: 0,
        wholeFile: 0,
        wholeFileShare: 0,
        repeated: 0,
        media: { total: 0, wholeFile: 0, wholeFileShare: 0, repeated: 0, bytes: 0 },
        code: { total: 0, wholeFile: 0, wholeFileShare: 0, repeated: 0, bytes: 0 },
        topRepeated: [],
      },
    }
  );
}

// ---- action plan synthesis -----------------------------------------------------------------------------------------

export interface ActionFix {
  id: string;
  severity: "waste" | "lever";
  score: number;
  title: string;
  where: string;
  figure: string;
  figureNote: string;
  why: string;
  snippetTitle: string;
  snippet: string;
  copyLabel: string;
  ruleSection: string | null;
  ruleLabel: string | null;
  category: DiagCategory;
  evidence: FixEvidence;
  /** True when the figure is waste already paid for, in tokens or dollars. */
  spent: boolean;
}

/** The numbers a fix rests on, largest first. */
export interface FixEvidence {
  title: string;
  rows: { key: string; label: string; tool?: Tool; mono: boolean; value: string; pct: number; rest: boolean }[];
}

const EVIDENCE_ROWS = 4;

/** The few largest amounts, then one row for whatever is left of `total`, so the rows always add up. */
function evidenceOf(
  title: string,
  items: readonly { key: string; label: string; tool?: Tool; mono?: boolean; amount: number }[],
  total: number,
  format: (n: number) => string
): FixEvidence {
  const ranked = items.filter((x) => x.amount > 0).sort((a, b) => b.amount - a.amount);
  const sum = (list: typeof ranked) => list.reduce((a, x) => a + x.amount, 0);
  const all = Math.max(total, sum(ranked));
  const fits = ranked.length <= EVIDENCE_ROWS && all - sum(ranked) < all * 0.001;
  const shown = fits ? ranked : ranked.slice(0, EVIDENCE_ROWS - 1);
  const left = fits ? 0 : all - sum(shown);
  const most = Math.max(1e-9, left, ...shown.map((x) => x.amount));
  return {
    title,
    rows: [
      ...shown.map((x) => ({
        key: x.key,
        label: x.label,
        tool: x.tool,
        mono: x.mono ?? false,
        value: format(x.amount),
        pct: (100 * x.amount) / most,
        rest: false,
      })),
      ...(left > 0 ? [{ key: "rest", label: "Everything else", mono: false, value: format(left), pct: (100 * left) / most, rest: true }] : []),
    ],
  };
}

/** `mcp__server__tool` is too long for a narrow row; the last part is the tool. */
const toolLabel = (name: string): string => name.split("__").at(-1) || name;

const ERR_FIX_BULLET: Record<ErrorCategory, (name: string) => string> = {
  permission_denied: (name) =>
    `Before running \`${name}\`, verify sandbox and path scope; if blocked by permissions, adjust scope or request escalation once instead of retrying the same failing command.`,
  not_found: (name) =>
    `Verify target paths and binaries exist before calling \`${name}\` to avoid missing-path retries.`,
  timeout: (name) =>
    `Narrow scope and set bounded timeouts on \`${name}\` so long-running commands do not hang or loop.`,
  exit_nonzero: (name) =>
    `When \`${name}\` exits non-zero, read the first failing error line and fix the root cause before re-running.`,
  mcp_error: (name) =>
    `If MCP tool \`${name}\` fails, check server health or inputs once before falling back rather than retrying.`,
  other: (name) => `Validate arguments and preconditions before retrying \`${name}\`.`,
};

export function buildActionPlan(data: UsageData, active: AgentFilter, unit: Unit = "usd"): ActionFix[] {
  const ins = data.insights;
  const m = measureFor(unit);
  const fixes: ActionFix[] = [];
  // Which agent a row belongs to only needs saying when there are several.
  const owner = (tool: Tool) => (active === "all" ? tool : undefined);

  // 1. Tool error clusters & retry loops
  const errClusters = ins.errorClusters.clusters.filter((c) => matchesAgent(c.tool, active));
  const errByTool = ins.errorClusters.byTool.filter((e) => matchesAgent(e.tool, active));
  const recUsd = Math.max(0, errByTool.reduce((a, x) => a + x.recoveryUsd, 0) - sharedWaste(data, active));
  const recShown = Math.max(0, errByTool.reduce((a, x) => a + m.pick(x.recoveryUsd, x.recoveryTokens), 0) - sharedWaste(data, active, unit));
  const totalErr = errByTool.reduce((a, x) => a + x.totalErrors, 0);
  const totalStreaks = errByTool.reduce((a, x) => a + x.retryStreaks, 0);
  if (errClusters.length > 0 || recUsd >= 0.5) {
    const top = errClusters.slice(0, 3);
    const bullets = top.map((c) => `- ${ERR_FIX_BULLET[c.dominantCategory](c.name)}`);
    bullets.push("- Stop after 2 consecutive failures on the same tool; diagnose the root cause before retrying.");
    const rule = `### Tool Error Guardrails\n${bullets.join("\n")}`;
    const lead = top[0];
    fixes.push({
      id: "error-rules",
      severity: "waste",
      score: Math.max(10, recUsd * 10 + totalStreaks * 8),
      title: lead ? `Set guardrails for ${lead.name}` : "Stop retrying failed tool calls",
      where: "AGENTS.md or CLAUDE.md",
      figure: recUsd > 0 ? m.short(recShown) : int(totalErr),
      figureNote: recUsd > 0 ? (unit === "usd" ? "on failed calls" : "tokens on failed calls") : "tool errors",
      spent: recUsd > 0,
      why: lead
        ? `${lead.name} failed ${plural(lead.errors, ["time", "times"])}, most often on ${ERR_CAT[lead.dominantCategory].toLowerCase()}${lead.retryStreaks > 0 ? `, and looped ${plural(lead.retryStreaks, ["time", "times"])}` : ""}.`
        : `${plural(totalErr, ["tool error", "tool errors"])} set off extra turns.`,
      snippetTitle: "AGENTS.md or CLAUDE.md",
      snippet: rule,
      copyLabel: "Copy rule",
      ruleSection: rule,
      ruleLabel: "Error guardrails",
      category: "friction",
      evidence: evidenceOf(
        "Failures by tool",
        errClusters.map((c) => ({ key: `${c.tool}-${c.name}`, label: toolLabel(c.name), tool: owner(c.tool), mono: true, amount: c.errors })),
        totalErr,
        int
      ),
    });
  }

  // 2. Cache breaks (Idle TTL vs Shape change)
  const cfList = ins.cacheForensics.filter((f) => matchesAgent(f.tool, active));
  const totalBreaks = cfList.reduce((a, f) => a + f.breaks, 0);
  const breakUsd = cfList.reduce((a, f) => a + f.extraUsd, 0);
  const breakShown = cfList.reduce((a, f) => a + m.pick(f.extraUsd, f.extraTokens), 0);
  const idleBreaks = cfList.reduce((a, f) => a + f.idleTtl.count, 0);
  const shapeBreaks = cfList.reduce((a, f) => a + f.shapeChange.count, 0);
  if (totalBreaks >= 2 || breakUsd >= 1) {
    const idleDom = idleBreaks >= shapeBreaks;
    const rule = idleDom
      ? "### Prompt Cache Hygiene\n- When a task ends on a large thread, suggest `/compact` while the prompt cache is still warm.\n- After a long pause, suggest a new thread if the history isn't needed; a cold `/compact` costs full price.\n- Batch related follow-up edits together while the prompt cache stays warm."
      : "### Prompt Cache Hygiene\n- Avoid toggling MCP servers, tools, or system prompts mid-session; each schema mutation invalidates the cached prefix.\n- Use `/compact` or start a fresh thread when switching tasks.";
    fixes.push({
      id: "cache-breaks",
      severity: "waste",
      score: Math.max(8, breakUsd * 10 + totalBreaks),
      title: idleDom ? "Compact before a pause, not after" : "Keep tools and prompts stable mid-session",
      where: "AGENTS.md or CLAUDE.md",
      figure: m.short(breakShown),
      figureNote: unit === "usd" ? "in cold re-reads" : "tokens re-sent cold",
      spent: breakShown > 0,
      why: `The cache went cold ${plural(totalBreaks, ["time", "times"])}, ${int(idleBreaks)} of them after a pause${shapeBreaks > 0 ? ` and ${int(shapeBreaks)} after a prompt or tool change` : ""}.`,
      snippetTitle: "AGENTS.md or CLAUDE.md",
      snippet: rule,
      copyLabel: "Copy rule",
      ruleSection: rule,
      ruleLabel: "Cache hygiene",
      category: "cache",
      evidence: evidenceOf(
        "Cold re-reads by cause",
        [
          { key: "idle", label: "After a pause", amount: cfList.reduce((a, f) => a + m.pick(f.idleTtl.costUsd, f.idleTtl.tokens), 0) },
          { key: "shape", label: "Prompt or tools changed", amount: cfList.reduce((a, f) => a + m.pick(f.shapeChange.costUsd, f.shapeChange.tokens), 0) },
          { key: "active", label: "Missed while active", amount: cfList.reduce((a, f) => a + m.pick(f.activeMiss.costUsd, f.activeMiss.tokens), 0) },
        ],
        breakShown,
        m.short
      ),
    });
  }

  // 3. Unused MCP servers (Claude Code schema tax)
  const cc = ins.schemaTax.claude && matchesAgent("claude", active) ? ins.schemaTax.claude : null;
  if (cc && cc.lowUseServers.length > 0) {
    const low = cc.lowUseServers;
    const savedTok = low.reduce((a, s) => a + s.schemaTokensPerTurn, 0);
    const cliNames = low.filter((s) => !/^[0-9a-f-]{16,}$/i.test(s.server)).slice(0, 6);
    const cmds = [
      `# Review & disable ${int(low.length)} low-use MCP server${low.length === 1 ? "" : "s"} (~${compact(savedTok)} tok/turn)`,
      "claude mcp list",
      ...cliNames.map((s) => `claude mcp remove ${s.server}`),
      ...(cliNames.length < low.length ? ["# Run /mcp inside Claude Code to disable plugin-managed servers"] : []),
    ].join("\n");
    fixes.push({
      id: "mcp-prune",
      severity: savedTok >= 2000 ? "waste" : "lever",
      score: Math.max(7, savedTok / 120),
      title: `Disable ${int(low.length)} idle MCP server${low.length === 1 ? "" : "s"}`,
      where: "Terminal, or /mcp in Claude Code",
      figure: `~${compact(savedTok)}`,
      figureNote: "tokens on every turn",
      spent: false,
      why: `${low
        .slice(0, 2)
        .map((s) => serverLabel(s.server))
        .join(", ")}${low.length > 2 ? ` and ${low.length - 2} more` : ""} load with every turn and are almost never called.`,
      snippetTitle: "Terminal",
      snippet: cmds,
      copyLabel: "Copy commands",
      ruleSection: null,
      ruleLabel: null,
      category: "schema",
      evidence: evidenceOf(
        "Tokens a turn by server",
        low.map((s) => ({ key: s.server, label: serverLabel(s.server), mono: true, amount: s.schemaTokensPerTurn })),
        savedTok,
        compact
      ),
    });
  }

  // 4. Payload & Media Bloat
  const pb = activePayloadStats(ins.payloadBloat, active);
  const bloatTools = ins.payloadBloat.byTool.filter((t) => matchesAgent(t.tool, active));
  const bloatOf = (t: (typeof bloatTools)[number]) => (pb.amplifiedTokens > 0 ? t.amplifiedTokens : t.jumboCount);
  const topBloat = bloatTools.reduce<(typeof bloatTools)[number] | null>((a, t) => (bloatOf(t) > (a ? bloatOf(a) : 0) ? t : a), null);
  const topRep = pb.fileReads.topRepeated[0];
  if (pb.jumboCount >= 3 || pb.fileReads.wholeFileShare >= 0.45 || pb.fileReads.repeated >= 5) {
    const bullets: string[] = [];
    if (pb.fileReads.wholeFile > 0) {
      bullets.push(
        "- Always pass targeted line ranges (`StartLine`/`EndLine` or `offset`/`limit`) when reading files instead of reading whole files."
      );
    }
    if (pb.fileReads.repeated > 0) {
      bullets.push(
        `- Do not re-read unchanged files or screenshots already inspected in this thread${topRep ? ` (e.g. \`${baseName(topRep.path)}\`)` : ""}.`
      );
    }
    if (pb.jumboCount > 0) {
      bullets.push(
        "- Keep shell, test, and search outputs under 16 KB using quiet flags, targeted paths, or `| tail -n 60`."
      );
    }
    const rule = `### Context & Output Budget\n${bullets.join("\n")}`;
    fixes.push({
      id: "payload-bloat",
      severity: pb.jumboCount >= 20 || pb.amplifiedTokens >= 5_000_000 ? "waste" : "lever",
      score: Math.max(6, Math.min(80, pb.amplifiedTokens / 1_500_000 + pb.jumboCount * 0.2)),
      title: "Read line ranges and trim tool output",
      where: "AGENTS.md or CLAUDE.md",
      figure: pb.amplifiedTokens > 0 ? compact(pb.amplifiedTokens) : int(pb.jumboCount),
      figureNote: pb.amplifiedTokens > 0 ? "tokens re-read" : "oversized outputs",
      spent: false,
      why: `${plural(pb.jumboCount, ["output", "outputs"])} over 16 KB stayed in context${topBloat ? `, and ${toolLabel(topBloat.toolName)} cost the most` : ""}. ${Math.round(pb.fileReads.wholeFileShare * 100)}% of reads took the whole file.`,
      snippetTitle: "AGENTS.md or CLAUDE.md",
      snippet: rule,
      copyLabel: "Copy rule",
      ruleSection: rule,
      ruleLabel: "Ranged reads & output budget",
      category: "payloads",
      evidence: evidenceOf(
        pb.amplifiedTokens > 0 ? "Tokens re-read by tool" : "Oversized outputs by tool",
        bloatTools.map((t) => ({ key: `${t.tool}-${t.toolName}`, label: toolLabel(t.toolName), tool: owner(t.tool), mono: true, amount: bloatOf(t) })),
        pb.amplifiedTokens > 0 ? pb.amplifiedTokens : pb.jumboCount,
        pb.amplifiedTokens > 0 ? compact : int
      ),
    });
  }

  // 5. Subagent & Flagship Model Routing
  const sr = ins.subagentRouting;
  const agL = matchesAgent("antigravity", active) ? sr.antigravityLaunches : null;
  const subRows = sr.byTool.filter((t) => matchesAgent(t.tool, active));
  const heavySub = subRows.find((t) => t.subagentEvents >= 5 && t.subagentFlagshipShare >= 0.5);
  const agInheritHigh = Boolean(agL && agL.inheritCount >= 3 && agL.inheritShare >= 0.4);
  if (agInheritHigh || heavySub) {
    const bullets: string[] = [];
    if (agInheritHigh && agL) {
      const types = agL.byTypeName
        .filter((x) => x.inheritShare >= 0.5)
        .slice(0, 2)
        .map((x) => `\`${x.typeName}\``)
        .join(", ");
      bullets.push(
        `- Explicitly pass \`Model: "flash"\` or \`"flash_lite"\` on read-only/utility subagent launches${types ? ` (e.g. ${types})` : ""} instead of \`"inherit"\`.`
      );
    }
    if (heavySub) {
      bullets.push(
        "- Route routine exploration, search, and verification subagents to mid/fast models (Sonnet, Haiku, or Flash) rather than flagship models."
      );
    }
    bullets.push("- Reserve flagship models for complex architecture, multi-file debugging, and tricky edits.");
    const rule = `### Subagent & Model Routing\n${bullets.join("\n")}`;
    fixes.push({
      id: "subagent-routing",
      severity: "lever",
      score: Math.max(5, (agL?.inheritCount ?? 0) * 0.6 + (heavySub ? heavySub.subagentValueUsd : 0)),
      title: "Send routine subagents to a faster model",
      where: "AGENTS.md or CLAUDE.md",
      figure: `${Math.round((agInheritHigh && agL ? agL.inheritShare : (heavySub?.subagentFlagshipShare ?? 0)) * 100)}%`,
      figureNote: agInheritHigh ? "inherit your main model" : "of spend on flagship",
      spent: false,
      why:
        agInheritHigh && agL
          ? `${int(agL.inheritCount)} of ${int(agL.total)} Antigravity subagents inherited your main model instead of a fast one.`
          : `Routine ${heavySub ? `${TOOL_META[heavySub.tool].name} ` : ""}subagents ran on a flagship model.`,
      snippetTitle: "AGENTS.md or CLAUDE.md",
      snippet: rule,
      copyLabel: "Copy rule",
      ruleSection: rule,
      ruleLabel: "Subagent routing",
      category: "wait",
      evidence:
        agInheritHigh && agL
          ? evidenceOf(
              "Launches by model",
              agL.byModel.map((m) => ({ key: m.model, label: m.model === "inherit" ? "Inherited" : m.model, mono: m.model !== "inherit", amount: m.count })),
              agL.total,
              int
            )
          : evidenceOf(
              unit === "usd" ? "Subagent spend by model" : "Subagent tokens by model",
              [
                {
                  key: "flagship",
                  label: "Flagship models",
                  amount: m.pick((heavySub?.subagentFlagshipShare ?? 0) * (heavySub?.subagentValueUsd ?? 0), heavySub?.subagentFlagshipTokens ?? 0),
                },
              ],
              m.pick(heavySub?.subagentValueUsd ?? 0, heavySub?.subagentTokens ?? 0),
              m.short
            ),
    });
  }

  fixes.sort((a, b) => (a.severity === b.severity ? b.score - a.score : a.severity === "waste" ? -1 : 1));
  return fixes;
}

export function combinedPatchText(plan: readonly ActionFix[], excluded: ReadonlySet<string>): string {
  const sections = plan.filter((f) => f.ruleSection && !excluded.has(f.id)).map((f) => f.ruleSection);
  if (sections.length === 0) return "";
  return `## Inferencache Token Efficiency Rules\n\n${sections.join("\n\n")}\n`;
}

export function fixForFinding(findingId: string, plan: readonly ActionFix[]): ActionFix | null {
  if (!findingId || plan.length === 0) return null;
  if (findingId.endsWith("-error-clusters")) return plan.find((f) => f.id === "error-rules") ?? null;
  if (findingId.endsWith("-cache-breaks")) return plan.find((f) => f.id === "cache-breaks") ?? null;
  if (findingId.endsWith("-schema-tax")) return plan.find((f) => f.id === "mcp-prune") ?? null;
  if (findingId.endsWith("-payload-bloat") || findingId.endsWith("-tool-bloat")) {
    return plan.find((f) => f.id === "payload-bloat") ?? null;
  }
  if (findingId.endsWith("-subagent-routing") || findingId.endsWith("-subagents")) {
    return plan.find((f) => f.id === "subagent-routing") ?? null;
  }
  return null;
}

// ---- waste and the activity timeline --------------------------------------------------------------------------------

/** Every token of a tool's work in the range. */
export const workTokens = (t: { totals: { input: number; output: number; cacheRead: number; cacheWrite: number } }): number =>
  t.totals.input + t.totals.output + t.totals.cacheRead + t.totals.cacheWrite;

/** Work and waste over the agents shown, in the unit picked. */
export interface WasteFigures {
  events: number;
  work: number;
  /** Turns without a price: left out of dollar figures, still counted in tokens. */
  unpriced: number;
  breaks: number;
  /** Cache breaks: tokens sent again at full price, or what that cost. */
  breakWaste: number;
  errors: number;
  /** Turns spent on failed calls, less the part a cache break already counts. */
  recoveryWaste: number;
  waste: number;
}

export function wasteFor(data: UsageData, agent: AgentFilter, unit: Unit = "usd"): WasteFigures {
  const ins = data.insights;
  const m = measureFor(unit);
  const tools = data.tools.filter((t) => t.found && matchesAgent(t.tool, agent));
  const cache = ins.cacheHealth.filter((c) => matchesAgent(c.tool, agent));
  const errs = ins.errorClusters.byTool.filter((e) => matchesAgent(e.tool, agent));
  const breakWaste = cache.reduce((a, c) => a + m.pick(c.breakCostUsd, c.breakTokens), 0);
  const recoveryWaste = Math.max(0, errs.reduce((a, e) => a + m.pick(e.recoveryUsd, e.recoveryTokens), 0) - sharedWaste(data, agent, unit));
  return {
    events: tools.reduce((a, t) => a + t.totals.events, 0),
    work: tools.reduce((a, t) => a + m.pick(t.totals.valueUsd, workTokens(t)), 0),
    unpriced: unit === "usd" ? tools.reduce((a, t) => a + t.totals.unpricedEvents, 0) : 0,
    breaks: cache.reduce((a, c) => a + c.breaks, 0),
    breakWaste,
    errors: errs.reduce((a, e) => a + e.totalErrors, 0),
    recoveryWaste,
    waste: breakWaste + recoveryWaste,
  };
}

export interface CauseRow {
  key: "5m" | "1h" | "active" | "shape";
  label: string;
  count: number;
  /** In the unit picked. */
  amount: number;
}

/** Cache breaks by what came before them, largest first. */
export function breakCauses(data: UsageData, agent: AgentFilter, unit: Unit = "usd"): CauseRow[] {
  const m = measureFor(unit);
  const list = data.insights.cacheForensics.filter((c) => matchesAgent(c.tool, agent));
  const add = (pick: (c: (typeof list)[number]) => { count: number; costUsd: number; tokens: number }) =>
    list.reduce(
      (a, c) => ({ count: a.count + pick(c).count, amount: a.amount + m.pick(pick(c).costUsd, pick(c).tokens) }),
      { count: 0, amount: 0 }
    );
  return (
    [
      { key: "5m", label: "Paused past 5 minutes", ...add((c) => c.idleTtl5m) },
      { key: "1h", label: "Paused past 1 hour", ...add((c) => c.idleTtl1h) },
      { key: "active", label: "Missed while active", ...add((c) => c.activeMiss) },
      { key: "shape", label: "Prompt or tools changed", ...add((c) => c.shapeChange) },
    ] satisfies CauseRow[]
  )
    .filter((c) => c.count > 0)
    .sort((a, b) => b.amount - a.amount);
}

export interface TimeSlice {
  start: number;
  /** What the slice covers, such as "Tue, 6 PM to 12 AM". */
  title: string;
  /** Axis label. Most slices have none. */
  tick: string;
  tools: Partial<Record<Tool, ActivitySlice>>;
}

const shortWeekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: "short" });

/** How many of the report's slices go into one shown slice: fine for a chart, coarse for a table. */
// The second of each pair is the table's, kept to seven rows or fewer so the overview fits on one screen.
const FOLD: Record<RangeKey, readonly [number, number]> = { "24h": [1, 4], "7d": [1, 4], "30d": [1, 5], "3m": [7, 14] };

/** The activity timeline, labeled, in slices wide enough to point at. */
export function timeSlices(data: UsageData, coarse = false): TimeSlice[] {
  const { key, to } = data.range;
  const raw = data.timeline.activity;
  const fold = FOLD[key][coarse ? 1 : 0];
  const out: TimeSlice[] = [];
  for (let i = 0; i < raw.length; i += fold) {
    const group = raw.slice(i, i + fold);
    const start = group[0].start;
    const end = raw[i + fold]?.start ?? to;
    const tools: TimeSlice["tools"] = {};
    for (const b of group) {
      for (const tool of TOOLS) {
        const from = b.tools[tool];
        if (!from) continue;
        const into = (tools[tool] ??= { events: 0, valueUsd: 0, tokens: 0, wasteUsd: 0, wasteTokens: 0, breaks: 0, errorTurns: 0, cachedTokens: 0, promptTokens: 0 });
        for (const k of Object.keys(into) as (keyof ActivitySlice)[]) into[k] += from[k];
      }
    }
    const n = out.length;
    const hour = new Date(start).getHours();
    const hours = (span: number) => `${shortWeekdayFmt.format(start)}, ${hourName(hour)} to ${hourName(hour + span)}`;
    const days = `${dayFmt.format(start)} to ${dayFmt.format(end - 1)}`;
    const label = {
      "24h": { title: hours(fold), tick: hour % 6 < fold ? hourName(hour - (hour % 6)) : "" },
      "7d": { title: coarse ? weekdayFmt.format(start) : hours(6), tick: hour === 0 ? shortWeekdayFmt.format(start) : "" },
      "30d": { title: coarse ? days : weekdayFmt.format(start), tick: n % (coarse ? 2 : 5) === 0 ? dayFmt.format(start) : "" },
      "3m": { title: days, tick: n % (coarse ? 2 : 3) === 0 ? dayFmt.format(start) : "" },
    }[key];
    out.push({ start, tools, ...label });
  }
  return out;
}

/** Adds up one field of a slice over the agents shown. */
export const sliceSum = (slice: TimeSlice, agent: AgentFilter, field: keyof ActivitySlice): number =>
  TOOLS.reduce((a, t) => a + (matchesAgent(t, agent) ? (slice.tools[t]?.[field] ?? 0) : 0), 0);

export function busiestStretch(byHour: readonly number[]): { start: number; value: number } {
  let best = 0;
  let start = 0;
  for (let i = 0; i < 24; i++) {
    let v = 0;
    for (let k = 0; k < 5; k++) v += byHour[(i + k) % 24] ?? 0;
    if (v > best) {
      best = v;
      start = i;
    }
  }
  return { start, value: best };
}

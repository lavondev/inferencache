import { spawn } from "node:child_process";
import type { FileReadStats, PayloadBloatSummary } from "./diagnostics/payload-bloat.ts";
import type { ErrorClustersReport, SubagentRoutingReport } from "./diagnostics/friction-routing.ts";
import { createToolParseHealth, type ParseHealthSummary } from "./diagnostics/parse-health.ts";
import type { WaitTimeSummary } from "./diagnostics/workflow-metrics.ts";
import type { Tool, UsageBucket, UsageData } from "./usage.ts";

const DEFAULT_TOOL_NAMES: Record<Tool, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
};

export const COMPACT_BOX_WIDTH = 78;
const INNER_WIDTH = COMPACT_BOX_WIDTH - 4;

const COL_AGENT = 11;
const COL_SESS = 4;
const COL_HIT = 9;
const COL_WORK = 14;
const COL_BREAKS = 12;
const COL_WAIT = 6;
const COL_EQUIV = 9;

const nf = new Intl.NumberFormat("en-US");
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const CTRL_RE = /[\x00-\x1f\x7f]+/g;
const UNSAFE_URL_CHARS_RE = /[\x00-\x20\x7f"'`$&|;<>()^%\\]/;

export interface TokenCountsInput {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface WorkSplit {
  /** Actual non-cache tokens processed and generated (input + output + cacheWrite). */
  freshTokens: number;
  /** Prompt tokens served from the provider's prefix cache. */
  cachedTokens: number;
  /** Combined fresh and cache-read tokens (freshTokens + cacheRead). */
  totalTokens: number;
  /** Share of totalTokens that were fresh non-cache work (0..1). */
  freshShare: number;
  /** Total prompt context tokens sent (input + cacheRead + cacheWrite). */
  promptTokens: number;
  /** Share of promptTokens served from prompt cache (0..1). */
  cacheHitRate: number;
}

export interface OpenBrowserOptions {
  platform?: NodeJS.Platform | undefined;
  spawnFn?: typeof spawn | undefined;
}

/**
 * Parses the `--agent` CLI flag into a canonical `Tool`, `null` when omitted,
 * or `"invalid"` when unrecognized. Accepts `"claude-code"` as an alias for `"claude"`.
 */
export function parseAgentFlag(raw: string | undefined): Tool | null | "invalid" {
  if (raw === undefined) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "claude" || normalized === "claude-code") return "claude";
  if (normalized === "codex") return "codex";
  if (normalized === "antigravity") return "antigravity";
  return "invalid";
}

/**
 * Computes non-cache ("fresh work") vs. cache-read token shares so high prompt-cache
 * hit rates do not obscure massive context replay or fresh cache writes.
 */
export function computeWorkSplit(counts: TokenCountsInput): WorkSplit {
  const input = Number.isFinite(counts.input) && counts.input > 0 ? counts.input : 0;
  const output = Number.isFinite(counts.output) && counts.output > 0 ? counts.output : 0;
  const cacheRead = Number.isFinite(counts.cacheRead) && counts.cacheRead > 0 ? counts.cacheRead : 0;
  const cacheWrite = Number.isFinite(counts.cacheWrite) && counts.cacheWrite > 0 ? counts.cacheWrite : 0;

  const freshTokens = input + output + cacheWrite;
  const totalTokens = freshTokens + cacheRead;
  const freshShare = totalTokens > 0 ? freshTokens / totalTokens : 0;
  const promptTokens = input + cacheRead + cacheWrite;
  const cacheHitRate = promptTokens > 0 ? cacheRead / promptTokens : 0;

  return {
    freshTokens,
    cachedTokens: cacheRead,
    totalTokens,
    freshShare,
    promptTokens,
    cacheHitRate,
  };
}

function emptyFileReadStats(): FileReadStats {
  return {
    total: 0,
    wholeFile: 0,
    wholeFileShare: 0,
    repeated: 0,
    media: { total: 0, wholeFile: 0, wholeFileShare: 0, repeated: 0, bytes: 0 },
    code: { total: 0, wholeFile: 0, wholeFileShare: 0, repeated: 0, bytes: 0 },
    topRepeated: [],
  };
}

function filterPayloadBloat(pb: PayloadBloatSummary, agent: Tool): PayloadBloatSummary {
  const byAgent = pb.byAgent.filter((a) => a.tool === agent);
  const byTool = pb.byTool.filter((t) => t.tool === agent);
  const topPayloads = pb.topPayloads.filter((p) => p.tool === agent);
  const matched = byAgent[0];

  if (matched) {
    return {
      jumboThresholdBytes: pb.jumboThresholdBytes,
      totalCalls: matched.totalCalls,
      totalBytes: matched.totalBytes,
      jumboCount: matched.jumboCount,
      jumboBytes: matched.jumboBytes,
      amplifiedTokens: matched.amplifiedTokens,
      mediaAttachments: matched.mediaAttachments,
      truncatedOutputs: matched.truncatedOutputs,
      truncatedBytes: matched.truncatedBytes,
      byAgent,
      byTool,
      fileReads: {
        ...matched.fileReads,
        topRepeated: matched.fileReads.topRepeated.filter((r) => r.tool === agent),
      },
      topPayloads,
    };
  }

  const topRepeated = pb.fileReads.topRepeated.filter((r) => r.tool === agent);
  return {
    jumboThresholdBytes: pb.jumboThresholdBytes,
    totalCalls: byTool.reduce((s, t) => s + t.calls, 0),
    totalBytes: byTool.reduce((s, t) => s + t.totalBytes, 0),
    jumboCount: byTool.reduce((s, t) => s + t.jumboCount, 0),
    jumboBytes: byTool.reduce((s, t) => s + t.jumboBytes, 0),
    amplifiedTokens: byTool.reduce((s, t) => s + t.amplifiedTokens, 0),
    mediaAttachments: 0,
    truncatedOutputs: 0,
    truncatedBytes: 0,
    byAgent: [],
    byTool,
    fileReads: { ...emptyFileReadStats(), topRepeated },
    topPayloads,
  };
}

function filterErrorClusters(ec: ErrorClustersReport, agent: Tool): ErrorClustersReport {
  const byTool = ec.byTool.filter((e) => e.tool === agent);
  const clusters = ec.clusters.filter((c) => c.tool === agent);
  const retryStreaks = ec.retryStreaks.filter((r) => r.tool === agent);

  const totalErrors =
    byTool.length > 0 ? byTool.reduce((s, e) => s + e.totalErrors, 0) : clusters.reduce((s, c) => s + c.errors, 0);
  const totalRecoveryTurns =
    byTool.length > 0
      ? byTool.reduce((s, e) => s + e.recoveryTurns, 0)
      : clusters.reduce((s, c) => s + c.recoveryTurns, 0);
  const totalRecoveryUsd =
    byTool.length > 0
      ? byTool.reduce((s, e) => s + e.recoveryUsd, 0)
      : clusters.reduce((s, c) => s + c.recoveryUsd, 0);
  const totalRecoveryTokens =
    byTool.length > 0
      ? byTool.reduce((s, e) => s + e.recoveryTokens, 0)
      : clusters.reduce((s, c) => s + c.recoveryTokens, 0);

  return {
    clusters,
    byTool,
    retryStreaks,
    totalErrors,
    totalRecoveryTurns,
    totalRecoveryUsd,
    totalRecoveryTokens,
  };
}

function filterWaitTime(wt: WaitTimeSummary, agent: Tool): WaitTimeSummary {
  const byTool = wt.byTool.filter((w) => w.tool === agent);
  const byModel = wt.byModel.filter((m) => m.tool === agent);
  const topSessions = wt.topSessions.filter((s) => s.tool === agent);

  return {
    totalMs: byTool.reduce((s, w) => s + w.totalMs, 0),
    thinkingMs: byTool.reduce((s, w) => s + w.thinkingMs, 0),
    toolStreamMs: byTool.reduce((s, w) => s + w.toolStreamMs, 0),
    toolExecMs: byTool.reduce((s, w) => s + w.toolExecMs, 0),
    byTool,
    byModel,
    topSessions,
  };
}

function filterSubagentRouting(sr: SubagentRoutingReport, agent: Tool): SubagentRoutingReport {
  return {
    antigravityLaunches:
      agent === "antigravity"
        ? sr.antigravityLaunches
        : {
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
    claudeSubagents:
      agent === "claude"
        ? sr.claudeSubagents
        : {
            sessions: 0,
            events: 0,
            tokens: 0,
            valueUsd: 0,
            flagshipShare: 0,
            byModel: [],
          },
    byTool: sr.byTool.filter((t) => t.tool === agent),
  };
}

function scopeParseHealth(ph: ParseHealthSummary, agent: Tool): ParseHealthSummary {
  const own = ph.byTool[agent];
  return {
    status: own.status,
    filesScanned: own.filesScanned,
    unreadableFiles: own.unreadableFiles,
    malformedLines: own.malformedLines,
    oversizedLines: own.oversizedLines,
    droppedUsageLines: own.droppedUsageLines,
    unpricedModels: own.unpricedModels,
    warnings: ph.warnings.filter((w) => w.startsWith(`${DEFAULT_TOOL_NAMES[agent]}: `)),
    byTool: {
      claude: createToolParseHealth("claude"),
      codex: createToolParseHealth("codex"),
      antigravity: createToolParseHealth("antigravity"),
      [agent]: own,
    },
  };
}

/**
 * Pure function returning a `UsageData` copy scoped strictly to `agent`
 * (suitable for `--compact`, full `formatUsage`, and `--json`). Figures already combined across agents, such as a shared
 * file's touches, can't be split here: load the data with `UsageOptions.agent` to have those scoped too.
 */
export function filterUsageByAgent(data: UsageData, agent: Tool): UsageData {
  const tools = data.tools.filter((t) => t.tool === agent);
  const agentValue = tools.reduce((s, t) => s + t.totals.valueUsd, 0);

  const buckets: UsageBucket[] = data.timeline.buckets.map((b) => ({
    start: b.start,
    claudeUsd: agent === "claude" ? b.claudeUsd : 0,
    codexUsd: agent === "codex" ? b.codexUsd : 0,
    antigravityUsd: agent === "antigravity" ? b.antigravityUsd : 0,
    claudeTokens: agent === "claude" ? b.claudeTokens : 0,
    codexTokens: agent === "codex" ? b.codexTokens : 0,
    antigravityTokens: agent === "antigravity" ? b.antigravityTokens : 0,
  }));

  const activity = data.timeline.activity.map((b) => {
    const slice = b.tools[agent];
    return { start: b.start, tools: slice ? { [agent]: slice } : {} };
  });

  const ins = data.insights;
  const rhythm =
    agentValue > 0
      ? ins.rhythm.map((row) => [...row])
      : Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const rhythmTokens =
    agentValue > 0
      ? ins.rhythmTokens.map((row) => [...row])
      : Array.from({ length: 7 }, () => new Array<number>(24).fill(0));

  return {
    ...data,
    range: { ...data.range },
    tools,
    timeline: { unit: data.timeline.unit, buckets, activity },
    byProject: data.byProject.filter((p) => p.tool === agent),
    byModel: data.byModel.filter((m) => m.tool === agent),
    insights: {
      findings: ins.findings.filter((f) => f.tool === agent),
      rhythm,
      rhythmTokens,
      windows: agent === "claude" ? ins.windows.map((w) => ({ ...w })) : [],
      sessions: ins.sessions.filter((s) => s.tool === agent),
      cacheHealth: ins.cacheHealth.filter((c) => c.tool === agent),
      cacheForensics: ins.cacheForensics.filter((c) => c.tool === agent),
      toolBloat: ins.toolBloat.filter((b) => b.tool === agent),
      subagents: ins.subagents.filter((s) => s.tool === agent),
      payloadBloat: filterPayloadBloat(ins.payloadBloat, agent),
      schemaTax: {
        claude: agent === "claude" ? ins.schemaTax.claude : null,
        antigravity: agent === "antigravity" ? ins.schemaTax.antigravity : null,
      },
      waitTime: filterWaitTime(ins.waitTime, agent),
      byBranch: ins.byBranch.filter((b) => b.tools.includes(agent)).map((b) => ({ ...b, tools: [agent] })),
      hotFiles: ins.hotFiles
        .filter((f) => f.tools.includes(agent))
        .map((f) => ({ ...f, tools: f.tools.filter((t) => t === agent) })),
      errorClusters: filterErrorClusters(ins.errorClusters, agent),
      subagentRouting: filterSubagentRouting(ins.subagentRouting, agent),
    },
    ...(data.parseHealth ? { parseHealth: scopeParseHealth(data.parseHealth, agent) } : {}),
  };
}

// ---- compact card formatting helpers -------------------------------------------------------------------------------

function sanitizeText(raw: string): string {
  return raw.replace(ANSI_RE, "").replace(CTRL_RE, " ").trim();
}

function charLen(s: string): number {
  return [...s].length;
}

function sliceChars(s: string, count: number): string {
  return [...s].slice(0, count).join("");
}

function truncateText(raw: string, maxWidth: number): string {
  const clean = sanitizeText(raw);
  if (maxWidth <= 0) return "";
  const len = charLen(clean);
  if (len <= maxWidth) return clean;
  if (maxWidth <= 3) return sliceChars(clean, maxWidth);
  return `${sliceChars(clean, maxWidth - 3).trimEnd()}...`;
}

/**
 * Breaks text into at most `maxLines` lines of `width`, at spaces, so no word is cut. The last line keeps `reserve`
 * characters free for what follows it. Text that still does not fit ends at a word with "...".
 */
export function wrapWords(text: string, width: number, maxLines: number, reserve = 0): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (!line || charLen(next) <= width) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  // One word longer than a line is the only thing that has to be cut.
  for (let i = 0; i < lines.length; i++) if (charLen(lines[i]!) > width) lines[i] = truncateText(lines[i]!, width);

  // The last line leaves room for what follows: its last words move down a line until it does.
  for (let guard = 0; guard < words.length && lines.length > 0; guard++) {
    const last = lines[lines.length - 1]!;
    if (charLen(last) + reserve <= width || !last.includes(" ")) break;
    const cut = last.lastIndexOf(" ");
    lines[lines.length - 1] = last.slice(0, cut);
    lines.push(last.slice(cut + 1));
  }

  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let tail = kept[maxLines - 1]!;
  const room = width - reserve;
  while (tail.includes(" ") && charLen(`${tail}...`) > room) tail = tail.slice(0, tail.lastIndexOf(" "));
  tail = tail.replace(/[,;:·]$/, "").trimEnd();
  kept[maxLines - 1] = charLen(`${tail}...`) <= room ? `${tail}...` : truncateText(tail, room);
  return kept;
}

/** A row of the box for text that is already clean, so leading spaces (a hanging indent) are kept. */
function boxRowRaw(inner: string): string {
  const fitted = charLen(inner) > INNER_WIDTH ? sliceChars(inner, INNER_WIDTH) : inner;
  return `│ ${fitted}${" ".repeat(INNER_WIDTH - charLen(fitted))} │`;
}

function fitLeft(raw: string, width: number): string {
  const t = truncateText(raw, width);
  return t + " ".repeat(Math.max(0, width - charLen(t)));
}

function fitRight(raw: string, width: number): string {
  const t = truncateText(raw, width);
  return " ".repeat(Math.max(0, width - charLen(t))) + t;
}

function boxRow(inner: string): string {
  return `│ ${fitLeft(inner, INNER_WIDTH)} │`;
}

function fmtBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1_000) return `${Math.round(safe)} B`;
  if (safe < 1_000_000) {
    const kb = safe / 1_000;
    return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, "")} KB`;
  }
  if (safe < 1_000_000_000) {
    const mb = safe / 1_000_000;
    return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1).replace(/\.0$/, "")} MB`;
  }
  const gb = safe / 1_000_000_000;
  return `${gb.toFixed(2).replace(/\.?0+$/, "")} GB`;
}

function fmtTokens(n: number): string {
  const safe = Number.isFinite(n) && n > 0 ? n : 0;
  if (safe < 1000) return String(Math.round(safe));
  for (const [size, suffix] of [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "k"],
  ] as const) {
    if (safe >= size) {
      const v = safe / size;
      if (Math.round(v) >= 1000 && size === 1e3) return "1M";
      if (Math.round(v) >= 1000 && size === 1e6) return "1B";
      return `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, "")}${suffix}`;
    }
  }
  return String(Math.round(safe));
}

function fmtSessions(n: number): string {
  if (n < 1000) return String(Math.max(0, Math.round(n)));
  return fmtTokens(n);
}

function fmtUsd(n: number): string {
  if (!Number.isFinite(n) || n === 0) return "$0.00";
  if (Math.abs(n) < 0.01) return `$${n.toFixed(4)}`;
  if (Math.abs(n) < 1000) return `$${n.toFixed(2)}`;
  if (Math.abs(n) < 1_000_000) return `$${nf.format(Math.round(n))}`;
  return `$${(n / 1e6).toFixed(2)}M`;
}

/** A `+` marks a total that leaves out turns whose model has no list price. */
function fmtValueCell(valueUsd: number, events: number, unpricedEvents: number): string {
  if (events > 0 && unpricedEvents === events) return "unpriced";
  return `${fmtUsd(valueUsd)}${unpricedEvents > 0 ? "+" : ""}`;
}

function fmtBreakCell(breaks: number, extraUsd: number): string {
  if (breaks <= 0) return "0";
  const bStr = breaks < 1000 ? String(breaks) : fmtTokens(breaks);
  let cStr: string;
  if (extraUsd <= 0) {
    cStr = "$0";
  } else if (extraUsd < 0.01) {
    cStr = "<$0.01";
  } else if (extraUsd < 10) {
    cStr = `$${extraUsd.toFixed(2)}`;
  } else if (extraUsd < 100) {
    cStr = `$${extraUsd.toFixed(1).replace(/\.0$/, "")}`;
  } else if (extraUsd < 1000) {
    cStr = `$${Math.round(extraUsd)}`;
  } else {
    cStr = `$${fmtTokens(Math.round(extraUsd))}`;
  }
  const full = `${bStr} (+${cStr})`;
  if (full.length <= COL_BREAKS) return full;
  const rounded = extraUsd >= 1 ? `$${Math.round(extraUsd)}` : cStr;
  return `${bStr} (+${rounded})`;
}

function fmtWaitCell(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "-";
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
  if (totalMin < 600) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  const hrs = ms / 3_600_000;
  return `${hrs >= 100 ? Math.round(hrs) : hrs.toFixed(1).replace(/\.0$/, "")}h`;
}

interface TableCells {
  agent: string;
  sess: string;
  cacheHit: string;
  freshCached: string;
  breaks: string;
  wait: string;
  apiEquiv: string;
}

function renderTableRow(c: TableCells): string {
  return [
    fitLeft(c.agent, COL_AGENT),
    " ",
    fitRight(c.sess, COL_SESS),
    "  ",
    fitRight(c.cacheHit, COL_HIT),
    "  ",
    fitRight(c.freshCached, COL_WORK),
    " ",
    fitRight(c.breaks, COL_BREAKS),
    " ",
    fitRight(c.wait, COL_WAIT),
    "  ",
    fitRight(c.apiEquiv, COL_EQUIV),
  ].join("");
}

function tableRuleRow(): string {
  return renderTableRow({
    agent: "─".repeat(COL_AGENT),
    sess: "─".repeat(COL_SESS),
    cacheHit: "─".repeat(COL_HIT),
    freshCached: "─".repeat(COL_WORK),
    breaks: "─".repeat(COL_BREAKS),
    wait: "─".repeat(COL_WAIT),
    apiEquiv: "─".repeat(COL_EQUIV),
  });
}

function checkedDirsLine(data: UsageData): string {
  const prefix = "Empty · ";
  const maxDirsLen = INNER_WIDTH - prefix.length;

  const allUnique: string[] = [];
  for (const t of data.tools) {
    for (const d of t.dirs) {
      const clean = sanitizeText(d);
      if (clean && !allUnique.includes(clean)) allUnique.push(clean);
    }
  }
  if (allUnique.length === 0) {
    return "Empty · no transcript folders configured";
  }

  const fullJoined = allUnique.join(", ");
  if (charLen(fullJoined) <= maxDirsLen) {
    return `${prefix}${fullJoined}`;
  }

  // Pick each tool's primary/shortest folder (e.g. ~/.claude/projects over ~/.config/claude/projects).
  const primaryPerTool: string[] = [];
  for (const t of data.tools) {
    const candidates = t.dirs.map(sanitizeText).filter(Boolean);
    if (candidates.length === 0) continue;
    candidates.sort((a, b) => a.length - b.length);
    const chosen = candidates[0];
    if (chosen && !primaryPerTool.includes(chosen)) primaryPerTool.push(chosen);
  }
  return `${prefix}${primaryPerTool.join(", ")}`;
}

function buildCacheBreaksStrip(data: UsageData): string | null {
  const healthByTool = new Map(data.insights.cacheHealth.map((c) => [c.tool, c]));
  const forensicsByTool = new Map(data.insights.cacheForensics.map((c) => [c.tool, c]));

  let totalBreaks = 0;
  let totalExtraUsd = 0;
  let totalIdle = 0;
  let idle1h = 0;
  let shape = 0;
  let active = 0;
  let anyTtlEstimated = false;

  const toolsSeen = new Set<Tool>([...healthByTool.keys(), ...forensicsByTool.keys()]);
  for (const tool of toolsSeen) {
    const ch = healthByTool.get(tool);
    const cf = forensicsByTool.get(tool);
    totalBreaks += ch?.breaks ?? cf?.breaks ?? 0;
    totalExtraUsd += ch?.breakCostUsd ?? cf?.extraUsd ?? 0;
    if (!cf) continue;

    totalIdle += cf.idleTtl.count;
    idle1h += cf.idleTtl1h.count;
    shape += cf.shapeChange.count;
    active += cf.activeMiss.count;
    if (cf.breaks > 0 && cf.ttlEstimated) anyTtlEstimated = true;
  }

  if (totalBreaks <= 0) return null;

  const label = "Cache breaks  ";
  const causes: string[] = [];
  if (totalIdle > 0) {
    const oneHourNote = idle1h > 0 ? ` (${nf.format(idle1h)} 1h)` : "";
    const ttlNote = anyTtlEstimated ? " ~TTL" : idle1h > 0 ? "" : " >=5m";
    causes.push(`${nf.format(totalIdle)} idle${ttlNote}${oneHourNote}`);
  }
  if (shape > 0) causes.push(`${nf.format(shape)} shape`);
  if (active > 0) causes.push(`${nf.format(active)} active`);

  const suffix = causes.length > 0 ? ` · ${causes.join(" · ")}` : "";
  const verbose = `${label}${nf.format(totalBreaks)} warm->cold (+${fmtUsd(totalExtraUsd)})${suffix}`;
  if (charLen(verbose) <= INNER_WIDTH) return verbose;

  const concise = `${label}${nf.format(totalBreaks)} (+${fmtUsd(totalExtraUsd)})${suffix}`;
  return concise;
}

function buildContextBloatStrip(data: UsageData): string | null {
  const pb = data.insights.payloadBloat;
  const cc = data.insights.schemaTax.claude;
  const verboseParts: string[] = [];
  const compactParts: string[] = [];

  if (pb.jumboCount > 0) {
    verboseParts.push(`${nf.format(pb.jumboCount)} jumbo >=16KB (${fmtBytes(pb.jumboBytes)})`);
    compactParts.push(`${nf.format(pb.jumboCount)} jumbo >=16KB`);
  }
  if (pb.fileReads.total > 0 && pb.fileReads.wholeFile > 0) {
    const wf = `${Math.round(pb.fileReads.wholeFileShare * 100)}% whole-file`;
    verboseParts.push(wf);
    compactParts.push(wf);
  }
  if (cc && cc.sessionsWithShape > 0) {
    const lowUseMcpTok = Math.round(cc.lowUseServers.reduce((s, srv) => s + srv.schemaTokensPerTurn, 0));
    const zeroCallMcpTok = Math.round(
      cc.mcpServers.filter((srv) => srv.calls === 0).reduce((s, srv) => s + srv.schemaTokensPerTurn, 0),
    );
    const mcpUnusedTok = lowUseMcpTok > 0 ? lowUseMcpTok : zeroCallMcpTok;
    if (mcpUnusedTok > 0) {
      verboseParts.push(`~${fmtTokens(mcpUnusedTok)} unused MCP/turn`);
      compactParts.push(`~${fmtTokens(mcpUnusedTok)} unused MCP/turn`);
    } else if (cc.avgUnusedShare > 0 && cc.avgSchemaTokensPerTurn > 0) {
      const unusedTok = Math.round(cc.avgSchemaTokensPerTurn * cc.avgUnusedShare);
      if (unusedTok > 0) {
        verboseParts.push(`~${fmtTokens(unusedTok)} unused schema/turn`);
        compactParts.push(`~${fmtTokens(unusedTok)} unused schema/turn`);
      }
    }
  }

  if (verboseParts.length === 0) return null;
  const verbose = `Context bloat ${verboseParts.join(" · ")}`;
  if (charLen(verbose) <= INNER_WIDTH) return verbose;
  return `Context bloat ${compactParts.join(" · ")}`;
}

function buildFrictionStrip(data: UsageData): string | null {
  const ec = data.insights.errorClusters;
  const sr = data.insights.subagentRouting;
  const verboseParts: string[] = [];
  const compactParts: string[] = [];

  if (ec.totalErrors > 0) {
    const errNoun = `${nf.format(ec.totalErrors)} ${ec.totalErrors === 1 ? "error" : "errors"}`;
    const costNote = ec.totalRecoveryUsd > 0 ? ` (${fmtUsd(ec.totalRecoveryUsd)})` : "";
    verboseParts.push(`${errNoun}${costNote}`);
    compactParts.push(errNoun);
  }

  const streakCount = ec.byTool.reduce((s, t) => s + t.retryStreaks, 0) || ec.retryStreaks.length;
  if (streakCount > 0) {
    const st = `${nf.format(streakCount)} retry ${streakCount === 1 ? "streak" : "streaks"}`;
    verboseParts.push(st);
    compactParts.push(st);
  }

  const ag = sr.antigravityLaunches;
  const cc = sr.claudeSubagents;
  if (ag.inheritCount > 0) {
    const agStr = `${nf.format(ag.inheritCount)}/${nf.format(ag.total)} flagship-inherit`;
    verboseParts.push(agStr);
    compactParts.push(agStr);
  } else if (cc.events > 0) {
    const flagshipSessions = cc.byModel
      .filter((m) => m.tier === "flagship")
      .reduce((s, m) => s + m.sessions, 0);
    if (flagshipSessions > 0) {
      const ccStr = `${nf.format(flagshipSessions)}/${nf.format(cc.sessions)} flagship subagents`;
      verboseParts.push(ccStr);
      compactParts.push(ccStr);
    }
  }

  if (verboseParts.length === 0) return null;
  const verbose = `Friction      ${verboseParts.join(" · ")}`;
  if (charLen(verbose) <= INNER_WIDTH) return verbose;
  return `Friction      ${compactParts.join(" · ")}`;
}

function formatFreshPct(share: number): string {
  const pct = share * 100;
  if (pct <= 0) return "0%";
  if (pct < 0.1) return "<0.1%";
  if (pct < 10) return `${pct.toFixed(1).replace(/\.0$/, "")}%`;
  return `${Math.round(pct)}%`;
}

/**
 * Formats an X-screenshot-ready, fixed-width 78-column monochrome Unicode summary card
 * with zero ANSI escape codes so it renders cleanly in any dark/light terminal or pipe.
 */
export function formatUsageCompact(data: UsageData): string {
  const topBorder = `╭${"─".repeat(COMPACT_BOX_WIDTH - 2)}╮`;
  const divider = `├${"─".repeat(COMPACT_BOX_WIDTH - 2)}┤`;
  const bottomBorder = `╰${"─".repeat(COMPACT_BOX_WIDTH - 2)}╯`;

  const lines: string[] = [
    topBorder,
    boxRow(`Inferencache · Local Agent Diagnostics (${sanitizeText(data.range.label)})`),
    boxRow("100% local · zero proxy · API-equiv waste & cache audit"),
    divider,
  ];

  const activeTools = data.tools.filter((t) => t.found && t.totals.events > 0);
  const healthByTool = new Map(data.insights.cacheHealth.map((c) => [c.tool, c]));
  const forensicsByTool = new Map(data.insights.cacheForensics.map((c) => [c.tool, c]));
  const waitByTool = new Map(data.insights.waitTime.byTool.map((w) => [w.tool, w]));

  if (activeTools.length === 0) {
    lines.push(boxRow(checkedDirsLine(data)));
  } else {
    lines.push(
      boxRow(
        renderTableRow({
          agent: "Agent",
          sess: "Sess",
          cacheHit: "Cache Hit",
          freshCached: "Fresh / Cached",
          breaks: "Breaks (+$)",
          wait: "Wait",
          apiEquiv: "API-Equiv",
        }),
      ),
      boxRow(tableRuleRow()),
    );

    let sumSessions = 0;
    let sumInput = 0;
    let sumOutput = 0;
    let sumCacheRead = 0;
    let sumCacheWrite = 0;
    let sumBreaks = 0;
    let sumBreakUsd = 0;
    let sumWaitMs = 0;
    let sumValueUsd = 0;
    let sumEvents = 0;
    let sumUnpriced = 0;

    for (const t of activeTools) {
      const x = t.totals;
      const split = computeWorkSplit(x);
      const ch = healthByTool.get(t.tool);
      const cf = forensicsByTool.get(t.tool);
      const wt = waitByTool.get(t.tool);
      const breaks = ch?.breaks ?? cf?.breaks ?? 0;
      const breakUsd = ch?.breakCostUsd ?? cf?.extraUsd ?? 0;
      const waitMs = wt?.totalMs ?? 0;

      sumSessions += x.sessions;
      sumInput += x.input;
      sumOutput += x.output;
      sumCacheRead += x.cacheRead;
      sumCacheWrite += x.cacheWrite;
      sumBreaks += breaks;
      sumBreakUsd += breakUsd;
      sumWaitMs += waitMs;
      sumValueUsd += x.valueUsd;
      sumEvents += x.events;
      sumUnpriced += x.unpricedEvents;

      lines.push(
        boxRow(
          renderTableRow({
            agent: t.name || DEFAULT_TOOL_NAMES[t.tool],
            sess: fmtSessions(x.sessions),
            cacheHit: split.promptTokens > 0 ? `${Math.round(split.cacheHitRate * 100)}%` : "-",
            freshCached: `${fmtTokens(split.freshTokens)} / ${fmtTokens(split.cachedTokens)}`,
            breaks: fmtBreakCell(breaks, breakUsd),
            wait: fmtWaitCell(waitMs),
            apiEquiv: fmtValueCell(x.valueUsd, x.events, x.unpricedEvents),
          }),
        ),
      );
    }

    const totalSplit = computeWorkSplit({
      input: sumInput,
      output: sumOutput,
      cacheRead: sumCacheRead,
      cacheWrite: sumCacheWrite,
    });

    if (activeTools.length >= 2) {
      lines.push(
        boxRow(tableRuleRow()),
        boxRow(
          renderTableRow({
            agent: "Total",
            sess: fmtSessions(sumSessions),
            cacheHit: totalSplit.promptTokens > 0 ? `${Math.round(totalSplit.cacheHitRate * 100)}%` : "-",
            freshCached: `${fmtTokens(totalSplit.freshTokens)} / ${fmtTokens(totalSplit.cachedTokens)}`,
            breaks: fmtBreakCell(sumBreaks, sumBreakUsd),
            wait: fmtWaitCell(sumWaitMs),
            apiEquiv: fmtValueCell(sumValueUsd, sumEvents, sumUnpriced),
          }),
        ),
      );
    }

    lines.push(
      boxRow(
        `Fresh work: ${fmtTokens(totalSplit.freshTokens)} in+out+write (${formatFreshPct(totalSplit.freshShare)}) · Cached: ${fmtTokens(totalSplit.cachedTokens)} replayed prefix`,
      ),
    );
  }

  const strips = [
    buildCacheBreaksStrip(data),
    buildContextBloatStrip(data),
    buildFrictionStrip(data),
  ].filter((s): s is string => s !== null);

  if (strips.length > 0) {
    lines.push(divider);
    for (const s of strips) lines.push(boxRow(s));
  }

  const fixes = data.insights.findings
    .filter((f) => f.kind === "waste" || f.kind === "lever")
    .map((f, idx) => ({ f, idx }))
    .sort((a, b) => (a.f.kind === "waste" ? 0 : 1) - (b.f.kind === "waste" ? 0 : 1) || a.idx - b.idx)
    .slice(0, 3)
    .map(({ f }) => f);

  if (fixes.length > 0) {
    lines.push(divider, boxRow("Top Fixes"));
    for (let i = 0; i < fixes.length; i++) {
      const fix = fixes[i]!;
      const prefix = `${i + 1}. [${fix.kind}] `;
      const cmd = fix.command ? sanitizeText(fix.command) : "";
      const suffix = cmd ? ` -> ${cmd}` : "";
      const indent = " ".repeat(charLen(prefix));
      const width = INNER_WIDTH - charLen(prefix);
      const wrapped = wrapWords(sanitizeText(fix.title), width, 2, charLen(suffix));
      wrapped.forEach((line, j) => {
        const tail = j === wrapped.length - 1 ? suffix : "";
        lines.push(boxRowRaw(`${j === 0 ? prefix : indent}${line}${tail}`));
      });
    }
  }

  // Footer: parse health + dashboard command
  lines.push(divider);
  const runCmd = "Run: npx @inferencache/cache dashboard --open";
  const ph = data.parseHealth;
  if (!ph) {
    lines.push(boxRow("Parse health: not checked"));
  } else {
    const files = `${nf.format(ph.filesScanned)} ${ph.filesScanned === 1 ? "file" : "files"} scanned`;
    const n = ph.warnings.length;
    lines.push(boxRow(`Parse health: ${ph.status} · ${files}${n > 0 ? ` · ${nf.format(n)} ${n === 1 ? "warning" : "warnings"}` : ""}`));
    for (const w of ph.warnings.slice(0, 2)) lines.push(boxRow(`! ${w}`));
    if (n > 2) lines.push(boxRow(`  +${nf.format(n - 2)} more: run usage without --compact`));
  }
  lines.push(boxRow(runCmd));

  lines.push(bottomBorder);
  return lines.join("\n");
}

// ---- safe cross-platform browser opener ----------------------------------------------------------------------------

function isSafeLocalBrowserUrl(url: string): boolean {
  if (!url.startsWith("http://localhost:") && !url.startsWith("http://127.0.0.1:")) {
    return false;
  }
  if (UNSAFE_URL_CHARS_RE.test(url)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:") return false;
  if (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (!/^\d{1,5}$/.test(parsed.port)) return false;
  const port = Number(parsed.port);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/**
 * Safely launches a local dashboard URL (`http://localhost:<port>...` or `http://127.0.0.1:<port>...`)
 * in the user's default browser without blocking or crashing headless environments.
 */
export function openBrowserUrl(url: string, options?: OpenBrowserOptions): boolean {
  if (!isSafeLocalBrowserUrl(url)) return false;
  const platform = options?.platform ?? process.platform;
  const spawnFn = options?.spawnFn ?? spawn;

  let command: string;
  let args: string[];
  if (platform === "darwin") {
    command = "open";
    args = [url];
  } else if (platform === "win32") {
    command = "cmd";
    args = ["/c", "start", "", url];
  } else {
    command = "xdg-open";
    args = [url];
  }

  try {
    const child = spawnFn(command, args, { detached: true, stdio: "ignore", ...(platform === "win32" ? { windowsHide: true } : {}) });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

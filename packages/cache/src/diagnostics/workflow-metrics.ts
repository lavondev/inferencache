import { basename, posix } from "node:path";
import type { Tool, UsageEvent } from "../usage.ts";
import type { Finding } from "../usage-insights.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MAX_TOOL_EXEC_MS = 5 * MINUTE;
const WAIT_INFO_MIN_MS = 30 * MINUTE;
const WAIT_LEVER_MIN_MS = 2 * HOUR;
const TOP_LIMIT = 15;
const TOP_WAIT_SESSIONS = 10;

const CREATED_AT_LINE_RE = /^Created At:\s*([^\r\n]+)/;
const COMPLETED_AT_LINE_RE = /^Completed At:\s*([^\r\n]+)/;
const ASK_QUESTION_DURATION_RE = /^Duration:\s*\d+[hms]/;

export interface FileTouch {
  path: string;
  op: "read" | "write";
}

export interface WaitTimeByTool {
  tool: Tool;
  /** Model thinking duration (Claude Code) or bounded active turn latency (Codex, Antigravity). */
  thinkingMs: number;
  /** Tool input streaming duration (Claude Code). */
  toolStreamMs: number;
  /** Tool execution duration (Codex, Antigravity). */
  toolExecMs: number;
  totalMs: number;
  timedEvents: number;
}

export interface WaitTimeByModel {
  tool: Tool;
  model: string;
  thinkingMs: number;
  toolStreamMs: number;
  toolExecMs: number;
  totalMs: number;
  timedEvents: number;
}

export interface WaitTimeSession {
  tool: Tool;
  session: string;
  project: string;
  model: string | null;
  isSubagent: boolean;
  thinkingMs: number;
  toolStreamMs: number;
  toolExecMs: number;
  totalMs: number;
  events: number;
  valueUsd: number;
}

export interface WaitTimeSummary {
  totalMs: number;
  thinkingMs: number;
  toolStreamMs: number;
  toolExecMs: number;
  byTool: WaitTimeByTool[];
  byModel: WaitTimeByModel[];
  topSessions: WaitTimeSession[];
}

export interface BranchSummary {
  branch: string;
  sessions: number;
  events: number;
  tokens: number;
  thinkingMs: number;
  valueUsd: number;
  /** The agents that worked on it. */
  tools: Tool[];
  lastTs: number;
}

export interface HotFileSummary {
  path: string;
  reads: number;
  writes: number;
  touches: number;
  sessions: number;
  tools: Tool[];
  lastTs: number;
}

export interface WorkflowMetrics {
  waitTime: WaitTimeSummary;
  byBranch: BranchSummary[];
  hotFiles: HotFileSummary[];
}

const totalTokensOf = (e: UsageEvent): number =>
  e.usage.input + e.usage.output + e.usage.cacheRead + e.usage.cacheWrite5m + e.usage.cacheWrite1h;

const eventWaitParts = (e: UsageEvent): { thinkingMs: number; toolStreamMs: number; toolExecMs: number; totalMs: number } => {
  const thinkingMs = e.thinkingMs && e.thinkingMs > 0 ? e.thinkingMs : 0;
  const toolStreamMs = e.toolStreamMs && e.toolStreamMs > 0 ? e.toolStreamMs : 0;
  const toolExecMs = e.toolExecMs && e.toolExecMs > 0 ? e.toolExecMs : 0;
  return { thinkingMs, toolStreamMs, toolExecMs, totalMs: thinkingMs + toolStreamMs + toolExecMs };
};

/** Formats milliseconds into a compact human duration such as "450ms", "42s", "3m 10s", or "7h 55m". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  if (totalSec < 600) {
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }
  const totalMin = Math.round(ms / MINUTE);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

/** Parses `Created At:` / `Completed At:` headers at the top of Antigravity GENERIC tool outputs. */
export function parseAntigravityStepDurationMs(
  content: string,
): { createdMs: number; completedMs: number; durationMs: number } | null {
  if (!content.startsWith("Created At:")) return null;
  const lines = content.slice(0, 512).split(/\r?\n/, 4);
  const cm = lines[0] ? CREATED_AT_LINE_RE.exec(lines[0]) : null;
  const fm = (lines[1] ? COMPLETED_AT_LINE_RE.exec(lines[1]) : null) ?? (lines[2] ? COMPLETED_AT_LINE_RE.exec(lines[2]) : null);
  if (!cm?.[1] || !fm?.[1]) return null;
  // Exclude interactive user-prompt answers (`ask_question` logs `Duration: ...` after Completed At).
  const bodyFirst = (lines[2] && !COMPLETED_AT_LINE_RE.test(lines[2]) ? lines[2] : lines[3]) ?? "";
  if (ASK_QUESTION_DURATION_RE.test(bodyFirst.trim())) return null;
  const createdMs = Date.parse(cm[1].trim());
  const completedMs = Date.parse(fm[1].trim());
  if (!Number.isFinite(createdMs) || !Number.isFinite(completedMs) || completedMs < createdMs) return null;
  const durationMs = completedMs - createdMs;
  if (durationMs > MAX_TOOL_EXEC_MS) return null;
  return { createdMs, completedMs, durationMs };
}

const EXCLUDED_DIR_SEGMENTS = [
  "/.gemini/",
  "/.claude/",
  "/.codex/",
  "/.ssh/",
  "/.aws/",
  "/.gnupg/",
  "/.kube/",
  "/.config/gh/",
];
const EXCLUDED_HOME_PREFIXES = [
  "~/.gemini/",
  "~/.claude/",
  "~/.codex/",
  "~/.ssh/",
  "~/.aws/",
  "~/.gnupg/",
  "~/.kube/",
  "~/.config/gh/",
];
const SAFE_ENV_TEMPLATES = new Set([".env.example", ".env.sample", ".env.template", ".env.dist"]);
const SENSITIVE_BASENAMES = new Set([
  ".npmrc",
  ".netrc",
  ".pypirc",
  ".pgpass",
  ".dockercfg",
  "credentials",
  "credentials.json",
  "application_default_credentials.json",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
]);
const SENSITIVE_EXT_RE = /\.(?:pem|key|p12|pfx|kdbx)$/i;

const WINDOWS_DRIVE_RE = /^[A-Za-z]:\//;

/** Excludes internal agent config/log directories, temporary scratch folders, and sensitive credential/dotfile paths. */
export function isExcludedFilePath(rawPath: string): boolean {
  const p = rawPath.trim().replace(/\\/g, "/");
  if (!p || p.endsWith("/")) return true;
  const lower = p.toLowerCase();
  for (const seg of EXCLUDED_DIR_SEGMENTS) {
    if (lower.includes(seg) || lower.endsWith(seg.slice(0, -1))) return true;
  }
  for (const prefix of EXCLUDED_HOME_PREFIXES) {
    if (lower.startsWith(prefix)) return true;
  }
  if (lower.startsWith("/tmp/") || lower.startsWith("/private/tmp/") || lower.includes("/appdata/local/temp/")) return true;
  const base = posix.basename(lower);
  if ((base === ".env" || base.startsWith(".env.")) && !SAFE_ENV_TEMPLATES.has(base)) return true;
  if (SENSITIVE_BASENAMES.has(base)) return true;
  if (SENSITIVE_EXT_RE.test(base)) return true;
  return false;
}

/** Normalizes a file path (resolving relative paths against `cwd` when given) and returns null if excluded. */
export function normalizeFilePath(rawPath: string, cwd?: string | null): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0") || trimmed.includes("://")) return null;
  const slashed = trimmed.replace(/\\/g, "/");
  const cwdSlashed = cwd ? cwd.trim().replace(/\\/g, "/") : null;
  let resolved: string;
  if (slashed.startsWith("/")) {
    resolved = posix.normalize(slashed);
  } else if (WINDOWS_DRIVE_RE.test(slashed)) {
    const drive = slashed.slice(0, 2);
    resolved = `${drive}${posix.normalize(slashed.slice(2))}`;
  } else if (cwdSlashed && cwdSlashed.startsWith("/")) {
    resolved = posix.resolve(cwdSlashed, slashed);
  } else if (cwdSlashed && WINDOWS_DRIVE_RE.test(cwdSlashed)) {
    const drive = cwdSlashed.slice(0, 2);
    resolved = `${drive}${posix.resolve(cwdSlashed.slice(2), slashed)}`;
  } else {
    resolved = posix.normalize(slashed);
  }
  if (resolved.length > 1 && resolved.endsWith("/")) return null;
  return isExcludedFilePath(resolved) ? null : resolved;
}

/** Aggregates F-14 thinking, tool-input streaming, bounded turn latency, and tool-execution wait times. */
export function analyzeWaitTime(events: readonly UsageEvent[], short: (path: string) => string): WaitTimeSummary {
  let totalMs = 0;
  let thinkingMs = 0;
  let toolStreamMs = 0;
  let toolExecMs = 0;

  const byToolMap = new Map<Tool, WaitTimeByTool>();
  const byModelMap = new Map<string, WaitTimeByModel>();
  const sessionMap = new Map<
    string,
    {
      tool: Tool;
      session: string;
      project: string;
      isSubagent: boolean;
      thinkingMs: number;
      toolStreamMs: number;
      toolExecMs: number;
      totalMs: number;
      events: number;
      valueUsd: number;
      models: Map<string, number>;
    }
  >();

  for (const e of events) {
    const w = eventWaitParts(e);
    const sk = `${e.tool}\0${e.session}`;
    let sess = sessionMap.get(sk);
    if (!sess) {
      sess = {
        tool: e.tool,
        session: e.session,
        project: e.project === null ? "(unknown folder)" : short(e.project),
        isSubagent: Boolean(e.isSubagent),
        thinkingMs: 0,
        toolStreamMs: 0,
        toolExecMs: 0,
        totalMs: 0,
        events: 0,
        valueUsd: 0,
        models: new Map(),
      };
      sessionMap.set(sk, sess);
    }
    sess.events++;
    sess.valueUsd += e.valueUsd ?? 0;
    if (e.isSubagent) sess.isSubagent = true;

    if (w.totalMs <= 0) continue;

    thinkingMs += w.thinkingMs;
    toolStreamMs += w.toolStreamMs;
    toolExecMs += w.toolExecMs;
    totalMs += w.totalMs;

    const toolAgg = byToolMap.get(e.tool) ?? {
      tool: e.tool,
      thinkingMs: 0,
      toolStreamMs: 0,
      toolExecMs: 0,
      totalMs: 0,
      timedEvents: 0,
    };
    toolAgg.thinkingMs += w.thinkingMs;
    toolAgg.toolStreamMs += w.toolStreamMs;
    toolAgg.toolExecMs += w.toolExecMs;
    toolAgg.totalMs += w.totalMs;
    toolAgg.timedEvents++;
    byToolMap.set(e.tool, toolAgg);

    const model = e.model ?? "(unknown model)";
    const mk = `${e.tool}\0${model}`;
    const modelAgg = byModelMap.get(mk) ?? {
      tool: e.tool,
      model,
      thinkingMs: 0,
      toolStreamMs: 0,
      toolExecMs: 0,
      totalMs: 0,
      timedEvents: 0,
    };
    modelAgg.thinkingMs += w.thinkingMs;
    modelAgg.toolStreamMs += w.toolStreamMs;
    modelAgg.toolExecMs += w.toolExecMs;
    modelAgg.totalMs += w.totalMs;
    modelAgg.timedEvents++;
    byModelMap.set(mk, modelAgg);

    sess.thinkingMs += w.thinkingMs;
    sess.toolStreamMs += w.toolStreamMs;
    sess.toolExecMs += w.toolExecMs;
    sess.totalMs += w.totalMs;
    if (e.model) sess.models.set(e.model, (sess.models.get(e.model) ?? 0) + w.totalMs);
  }

  const byWaitDesc = (a: { totalMs: number; thinkingMs: number }, b: { totalMs: number; thinkingMs: number }): number =>
    b.totalMs - a.totalMs || b.thinkingMs - a.thinkingMs;

  const byTool = [...byToolMap.values()].sort(byWaitDesc);
  const byModel = [...byModelMap.values()].sort(byWaitDesc).slice(0, TOP_LIMIT);
  const topSessions: WaitTimeSession[] = [...sessionMap.values()]
    .filter((s) => s.totalMs > 0)
    .map(({ models, ...rest }) => ({
      ...rest,
      model: [...models.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
    }))
    .sort((a, b) => b.totalMs - a.totalMs || b.valueUsd - a.valueUsd)
    .slice(0, TOP_WAIT_SESSIONS);

  return { totalMs, thinkingMs, toolStreamMs, toolExecMs, byTool, byModel, topSessions };
}

/** Groups sessions, events, tokens, thinkingMs, and API value by `gitBranch` (top 15 by valueUsd). */
export function analyzeBranches(events: readonly UsageEvent[]): BranchSummary[] {
  const byBranch = new Map<
    string,
    { branch: string; sessions: Set<string>; events: number; tokens: number; thinkingMs: number; valueUsd: number; tools: Set<Tool>; lastTs: number }
  >();
  for (const e of events) {
    const branch = e.gitBranch?.trim();
    if (!branch) continue;
    let entry = byBranch.get(branch);
    if (!entry) {
      entry = { branch, sessions: new Set(), events: 0, tokens: 0, thinkingMs: 0, valueUsd: 0, tools: new Set(), lastTs: 0 };
      byBranch.set(branch, entry);
    }
    entry.sessions.add(`${e.tool}\0${e.session}`);
    entry.tools.add(e.tool);
    entry.events++;
    entry.tokens += totalTokensOf(e);
    entry.thinkingMs += e.thinkingMs && e.thinkingMs > 0 ? e.thinkingMs : 0;
    entry.valueUsd += e.valueUsd ?? 0;
    if (e.ts > entry.lastTs) entry.lastTs = e.ts;
  }
  return [...byBranch.values()]
    .map(({ sessions, tools, ...rest }) => ({ ...rest, sessions: sessions.size, tools: [...tools].sort() }))
    .sort((a, b) => b.valueUsd - a.valueUsd || b.tokens - a.tokens || b.events - a.events)
    .slice(0, TOP_LIMIT);
}

/** Ranks top 15 workspace files touched across all agents by total reads + writes. */
export function analyzeHotFiles(events: readonly UsageEvent[], short: (path: string) => string): HotFileSummary[] {
  const byPath = new Map<
    string,
    { rawPath: string; reads: number; writes: number; sessions: Set<string>; tools: Set<Tool>; lastTs: number }
  >();
  for (const e of events) {
    if (!e.fileTouches || e.fileTouches.length === 0) continue;
    const sk = `${e.tool}\0${e.session}`;
    for (const touch of e.fileTouches) {
      const normalized = normalizeFilePath(touch.path, e.project);
      if (!normalized) continue;
      let entry = byPath.get(normalized);
      if (!entry) {
        entry = { rawPath: normalized, reads: 0, writes: 0, sessions: new Set(), tools: new Set(), lastTs: 0 };
        byPath.set(normalized, entry);
      }
      if (touch.op === "read") entry.reads++;
      else entry.writes++;
      entry.sessions.add(sk);
      entry.tools.add(e.tool);
      if (e.ts > entry.lastTs) entry.lastTs = e.ts;
    }
  }
  return [...byPath.values()]
    .map((entry) => ({
      path: short(entry.rawPath),
      reads: entry.reads,
      writes: entry.writes,
      touches: entry.reads + entry.writes,
      sessions: entry.sessions.size,
      tools: [...entry.tools].sort(),
      lastTs: entry.lastTs,
    }))
    .sort((a, b) => b.touches - a.touches || b.writes - a.writes || b.sessions - a.sessions || b.lastTs - a.lastTs)
    .slice(0, TOP_LIMIT);
}

/** Computes both F-14 (wait time) and F-15 (branches + hot files) from in-range usage events. */
export function analyzeWorkflowMetrics(events: readonly UsageEvent[], short: (path: string) => string): WorkflowMetrics {
  return {
    waitTime: analyzeWaitTime(events, short),
    byBranch: analyzeBranches(events),
    hotFiles: analyzeHotFiles(events, short),
  };
}

function figureDuration(ms: number): string {
  if (ms >= HOUR) return `${(ms / HOUR).toFixed(1).replace(/\.0$/, "")}h`;
  return `${Math.max(1, Math.round(ms / MINUTE))}m`;
}

/** Emits info (>=30m) or lever (>=2h) wait-time findings for F-14. */
export function waitTimeFindings(
  waitTime: WaitTimeSummary,
  names: Record<Tool, string>,
  modelName: (model: string | null) => string,
): Finding[] {
  const out: Finding[] = [];
  for (const w of waitTime.byTool) {
    if (w.totalMs < WAIT_INFO_MIN_MS) continue;
    const lever = w.totalMs >= WAIT_LEVER_MIN_MS;
    const parts: string[] = [];
    if (w.thinkingMs > 0) parts.push(`${formatDuration(w.thinkingMs)} ${w.tool === "claude" ? "thinking" : "model wait"}`);
    if (w.toolStreamMs > 0) parts.push(`${formatDuration(w.toolStreamMs)} tool streaming`);
    if (w.toolExecMs > 0) parts.push(`${formatDuration(w.toolExecMs)} tool execution`);

    const evidence: { label: string; value: string }[] = [];
    if (w.thinkingMs > 0) evidence.push({ label: w.tool === "claude" ? "Model thinking" : "Model turn latency", value: formatDuration(w.thinkingMs) });
    if (w.toolStreamMs > 0) evidence.push({ label: "Tool input streaming", value: formatDuration(w.toolStreamMs) });
    if (w.toolExecMs > 0) evidence.push({ label: "Tool execution", value: formatDuration(w.toolExecMs) });

    const topModel = waitTime.byModel.find((m) => m.tool === w.tool);
    if (topModel) {
      evidence.push({ label: "Slowest model", value: `${modelName(topModel.model)} · ${formatDuration(topModel.totalMs)}` });
    }
    const topSess = waitTime.topSessions.find((s) => s.tool === w.tool);
    if (topSess) {
      evidence.push({ label: "Longest session", value: `${formatDuration(topSess.totalMs)} · ${basename(topSess.project)}` });
    }

    const title =
      w.tool === "claude"
        ? `Waited ${formatDuration(w.totalMs)} on Claude Code thinking${w.toolStreamMs > 0 ? " and tool streaming" : ""}`
        : w.tool === "antigravity"
          ? `Waited ${formatDuration(w.totalMs)} on Antigravity turns${w.toolExecMs > 0 ? " and tool runs" : ""}`
          : `Waited ${formatDuration(w.totalMs)} on ${names[w.tool]}`;

    const action = lever
      ? w.tool === "claude"
        ? "Use Sonnet for routine edits and questions, or lower thinking effort on straightforward tasks to cut wait time."
        : w.tool === "codex"
          ? "Lower the reasoning effort or pick a smaller model for routine work, and keep build/test runs focused to cut turn wait time."
          : "Route exploration and subagents to Flash or Hydrogen, and keep build/test runs focused to cut turn wait time."
      : null;

    out.push({
      id: `${w.tool}-wait-time`,
      tool: w.tool,
      kind: lever ? "lever" : "info",
      title,
      figure: figureDuration(w.totalMs),
      figureNote: w.tool === "claude" ? "thinking & streaming wait" : "model & tool wait",
      summary: `Spent ${formatDuration(w.totalMs)} waiting across ${w.timedEvents.toLocaleString("en-US")} ${names[w.tool]} turns (${parts.join(", ")}).`,
      evidence,
      action,
      command: null,
    });
  }

  if (out.length === 0 && waitTime.totalMs >= WAIT_INFO_MIN_MS && waitTime.byTool.length > 0) {
    const primary = waitTime.byTool[0]!;
    const lever = waitTime.totalMs >= WAIT_LEVER_MIN_MS;
    const evidence: { label: string; value: string }[] = waitTime.byTool.map((w) => ({
      label: names[w.tool],
      value: formatDuration(w.totalMs),
    }));
    const topModel = waitTime.byModel[0];
    if (topModel) {
      evidence.push({ label: "Slowest model", value: `${modelName(topModel.model)} · ${formatDuration(topModel.totalMs)}` });
    }
    const topSess = waitTime.topSessions[0];
    if (topSess) {
      evidence.push({ label: "Longest session", value: `${formatDuration(topSess.totalMs)} · ${basename(topSess.project)}` });
    }
    out.push({
      id: `${primary.tool}-wait-time`,
      tool: primary.tool,
      kind: lever ? "lever" : "info",
      title: `Waited ${formatDuration(waitTime.totalMs)} across coding agents`,
      figure: figureDuration(waitTime.totalMs),
      figureNote: "combined wait time",
      summary: `Spent ${formatDuration(waitTime.totalMs)} waiting across ${waitTime.byTool.map((w) => `${names[w.tool]} (${formatDuration(w.totalMs)})`).join(" and ")}.`,
      evidence,
      action: lever ? "Route routine tasks and subagents to faster models (Sonnet, Flash, or Hydrogen) to cut wait time." : null,
      command: null,
    });
  }

  return out;
}

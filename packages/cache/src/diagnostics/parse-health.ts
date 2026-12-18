import type { Tool } from "../usage.ts";

export interface UnknownTypeCount {
  type: string;
  count: number;
}

/** Mutable per-file incremental counters stored on FileState in UsageReader. */
export interface FileParseHealthState {
  totalLines: number;
  matchedLines: number;
  malformedLines: number;
  oversizedLines: number;
  /** Lines containing token/usage signals that produced zero extracted usage/meta records (likely vendor schema drift). */
  droppedUsageLines: number;
  /** Bounded map (max 32 distinct keys) of unrecognized top-level record `type` values -> count. */
  unknownTypes: Map<string, number>;
}

export interface ToolParseHealth {
  tool: Tool;
  filesScanned: number;
  unreadableFiles: number;
  totalLines: number;
  matchedLines: number;
  malformedLines: number;
  oversizedLines: number;
  droppedUsageLines: number;
  unknownTypes: UnknownTypeCount[];
  unpricedModels: string[];
  unpricedEvents: number;
  status: "ok" | "warn";
}

export interface ParseHealthSummary {
  status: "ok" | "warn";
  filesScanned: number;
  unreadableFiles: number;
  malformedLines: number;
  oversizedLines: number;
  droppedUsageLines: number;
  unpricedModels: string[];
  warnings: string[];
  byTool: Record<Tool, ToolParseHealth>;
}

export interface SummarizeParseHealthInput {
  tools?: readonly Tool[] | undefined;
  filesScanned: Partial<Record<Tool, number>>;
  unreadableFiles?: Partial<Record<Tool, number>> | undefined;
  fileStates: Iterable<{ tool: Tool; health: FileParseHealthState }>;
  unpricedByTool?: Partial<Record<Tool, { events: number; models: Iterable<string> }>> | undefined;
}

export const MAX_UNKNOWN_TYPES_PER_FILE = 32;
export const MAX_REPORTED_UNKNOWN_TYPES = 8;
export const MAX_UNKNOWN_TYPE_LENGTH = 64;

/**
 * Unknown top-level record `type` values on candidate/usage-signal lines are informational at low counts,
 * and escalate to `status: "warn"` once a single unknown type appears at least this many times for a tool
 * (or whenever paired with `droppedUsageLines > 0`).
 */
export const UNKNOWN_TYPE_WARN_THRESHOLD = 5;

const ALL_TOOLS: readonly Tool[] = ["claude", "codex", "antigravity"];

const TOOL_DISPLAY_NAMES: Record<Tool, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
};

const TOOL_EVENT_NOUNS: Record<Tool, readonly [singular: string, plural: string]> = {
  claude: ["reply", "replies"],
  codex: ["response", "responses"],
  antigravity: ["turn", "turns"],
};

const FORBIDDEN_TYPE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Known valid top-level `type` values per coding agent so benign non-usage records
 * are never flagged as unknown types while unexpected vendor record types on candidate lines are tracked.
 */
export const KNOWN_RECORD_TYPES: Record<Tool, ReadonlySet<string>> = Object.freeze({
  claude: new Set<string>([
    "user",
    "assistant",
    "system",
    "summary",
    "file-history-snapshot",
    "queue-operation",
    "progress",
    "api-request",
    "api-request-shape",
    "tools-used",
    "attachment",
    // Seen in real Claude Code logs; none of these carry token usage.
    "api-request-blob",
    "api-request-route",
    "last-prompt",
    "relocated",
    "atis-latch",
    "custom-title",
    "ai-title",
    "agent-name",
    "file-history-delta",
    "cost-state",
    "mode",
    "pr-link",
    "data-flow-records",
    "data-flow-incomplete",
    "bridge-session",
    "derived-from",
    "artifact-autoreact-ledger",
  ]),
  codex: new Set<string>([
    "session_meta",
    "turn_context",
    "response_item",
    "token_usage_record",
    "event_msg",
    "compacted",
    "world_state",
  ]),
  antigravity: new Set<string>([
    "PLANNER_RESPONSE",
    "GENERIC",
    "ERROR_MESSAGE",
    "USER_INPUT",
    "SYSTEM_MESSAGE",
    "BROWSER_HOST_FACTS",
    "CHECKPOINT",
  ]),
});

const USAGE_SIGNAL_STRINGS: readonly string[] = [
  "input_tokens",
  "output_tokens",
  '"usage"',
  "PLANNER_RESPONSE",
  "cache_read",
  "token_usage_record",
  "token_count",
  "total_token_usage",
  "last_token_usage",
];

const USAGE_SIGNAL_BUFFERS: readonly Buffer[] = USAGE_SIGNAL_STRINGS.map((s) => Buffer.from(s, "utf8"));

const nf = new Intl.NumberFormat("en-US");

export function createFileParseHealth(): FileParseHealthState {
  return {
    totalLines: 0,
    matchedLines: 0,
    malformedLines: 0,
    oversizedLines: 0,
    droppedUsageLines: 0,
    unknownTypes: new Map(),
  };
}

/**
 * Fast substring/byte check returning true when a JSONL line carries strong token/usage keys.
 * Used to detect vendor schema drift when a line looks like a usage record yet produces zero parsed events.
 */
export function hasUsageSignal(line: Buffer | string): boolean {
  if (typeof line === "string") {
    if (line.length === 0) return false;
    for (let i = 0; i < USAGE_SIGNAL_STRINGS.length; i++) {
      if (line.includes(USAGE_SIGNAL_STRINGS[i]!)) return true;
    }
    return false;
  }
  if (Buffer.isBuffer(line)) {
    if (line.length === 0) return false;
    for (let i = 0; i < USAGE_SIGNAL_BUFFERS.length; i++) {
      if (line.includes(USAGE_SIGNAL_BUFFERS[i]!)) return true;
    }
    return false;
  }
  return false;
}

const asObject = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/**
 * True when a parsed record itself holds token counts (top level, `message`, `payload`, or a `usage` object in one of
 * those). Text that merely mentions token fields, such as a tool result quoting source code, doesn't count.
 */
export function carriesTokenCounts(record: Record<string, unknown>): boolean {
  for (const holder of [record, asObject(record["message"]), asObject(record["payload"])]) {
    if (!holder) continue;
    for (const [key, value] of Object.entries(holder)) {
      if (typeof value === "number" && /tokens$/i.test(key)) return true;
      const nested = /usage/i.test(key) ? asObject(value) : null;
      if (nested && Object.entries(nested).some(([k, v]) => typeof v === "number" && /tokens?/i.test(k))) return true;
    }
  }
  return false;
}

/** Cheap shape check for lines that aren't parsed: a JSONL record starts with `{` and ends with `}`. */
export function looksLikeJsonRecord(line: Buffer): boolean {
  let start = 0;
  let end = line.length - 1;
  while (start <= end && line[start]! <= 32) start++;
  while (end > start && line[end]! <= 32) end--;
  return end > start && line[start] === 123 && line[end] === 125;
}

function normalizeTypeKey(rawType: unknown): string | null {
  if (typeof rawType !== "string") return null;
  const trimmed = rawType.trim();
  if (trimmed.length === 0) return null;
  const truncated = trimmed.length > MAX_UNKNOWN_TYPE_LENGTH ? trimmed.slice(0, MAX_UNKNOWN_TYPE_LENGTH).trim() : trimmed;
  if (truncated.length === 0 || FORBIDDEN_TYPE_KEYS.has(truncated)) return null;
  return truncated;
}

/**
 * Safely normalizes and records an unrecognized top-level record `type` into bounded per-file state.
 * Ignores non-strings, empty strings, and prototype-pollution keys; caps distinct keys at `MAX_UNKNOWN_TYPES_PER_FILE`.
 */
export function recordUnknownType(state: FileParseHealthState, rawType: unknown): void {
  const key = normalizeTypeKey(rawType);
  if (key === null) return;
  const existing = state.unknownTypes.get(key);
  if (existing !== undefined) {
    state.unknownTypes.set(key, existing + 1);
    return;
  }
  if (state.unknownTypes.size < MAX_UNKNOWN_TYPES_PER_FILE) {
    state.unknownTypes.set(key, 1);
  }
}

export function isKnownRecordType(tool: Tool, rawType: unknown): boolean {
  if (typeof rawType !== "string") return false;
  const known = KNOWN_RECORD_TYPES[tool];
  return known !== undefined && known.has(rawType);
}

function isValidTool(tool: Tool): boolean {
  return tool === "claude" || tool === "codex" || tool === "antigravity";
}

function clampCount(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.trunc(value);
}

function sanitizeDisplayToken(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
}

export function createToolParseHealth(tool: Tool): ToolParseHealth {
  return {
    tool,
    filesScanned: 0,
    unreadableFiles: 0,
    totalLines: 0,
    matchedLines: 0,
    malformedLines: 0,
    oversizedLines: 0,
    droppedUsageLines: 0,
    unknownTypes: [],
    unpricedModels: [],
    unpricedEvents: 0,
    status: "ok",
  };
}

function sortUnknownTypes(counts: Map<string, number>): UnknownTypeCount[] {
  const list: UnknownTypeCount[] = [];
  for (const [type, count] of counts) {
    if (count > 0) list.push({ type, count });
  }
  list.sort((a, b) => b.count - a.count || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
  return list;
}

/**
 * Aggregates per-file and per-tool parse health diagnostics into a structured summary.
 *
 * Warning / status rule:
 * - A tool enters `status: "warn"` whenever any of these hold:
 *   1. `unreadableFiles > 0`
 *   2. `malformedLines > 0`
 *   3. `oversizedLines > 0`
 *   4. `droppedUsageLines > 0`
 *   5. `unpricedEvents > 0`
 *   6. Any unrecognized record `type` occurs `>= UNKNOWN_TYPE_WARN_THRESHOLD` (5) times for that tool.
 * - Fewer than 5 occurrences of an unknown record `type` without `droppedUsageLines > 0` remain informational
 *   (`unknownTypes` is populated on `ToolParseHealth`, while `status` stays `"ok"`).
 */
export function summarizeParseHealth(input: SummarizeParseHealthInput): ParseHealthSummary {
  const selectedTools: Tool[] = [];
  const selectedSet = new Set<Tool>();
  for (const tool of input.tools ?? ALL_TOOLS) {
    if (isValidTool(tool) && !selectedSet.has(tool)) {
      selectedSet.add(tool);
      selectedTools.push(tool);
    }
  }

  const byTool: Record<Tool, ToolParseHealth> = {
    claude: createToolParseHealth("claude"),
    codex: createToolParseHealth("codex"),
    antigravity: createToolParseHealth("antigravity"),
  };

  const unknownMaps: Record<Tool, Map<string, number>> = {
    claude: new Map(),
    codex: new Map(),
    antigravity: new Map(),
  };

  for (const tool of selectedTools) {
    byTool[tool].filesScanned = clampCount(input.filesScanned[tool]);
    byTool[tool].unreadableFiles = clampCount(input.unreadableFiles?.[tool]);
  }

  for (const entry of input.fileStates) {
    if (!entry || !selectedSet.has(entry.tool) || !entry.health) continue;
    const dst = byTool[entry.tool];
    const src = entry.health;
    dst.totalLines += clampCount(src.totalLines);
    dst.matchedLines += clampCount(src.matchedLines);
    dst.malformedLines += clampCount(src.malformedLines);
    dst.oversizedLines += clampCount(src.oversizedLines);
    dst.droppedUsageLines += clampCount(src.droppedUsageLines);

    const map = unknownMaps[entry.tool];
    for (const [rawKey, rawCount] of src.unknownTypes) {
      const key = normalizeTypeKey(rawKey);
      const count = clampCount(rawCount);
      if (key !== null && count > 0) {
        map.set(key, (map.get(key) ?? 0) + count);
      }
    }
  }

  const warnings: string[] = [];
  const allUnpricedModels = new Set<string>();
  let totalFilesScanned = 0;
  let totalUnreadableFiles = 0;
  let totalMalformedLines = 0;
  let totalOversizedLines = 0;
  let totalDroppedUsageLines = 0;
  let overallWarn = false;

  for (const tool of selectedTools) {
    const th = byTool[tool];
    const sortedUnknown = sortUnknownTypes(unknownMaps[tool]);
    th.unknownTypes = sortedUnknown.slice(0, MAX_REPORTED_UNKNOWN_TYPES);

    const unpricedEntry = input.unpricedByTool?.[tool];
    th.unpricedEvents = clampCount(unpricedEntry?.events);
    if (th.unpricedEvents > 0 && unpricedEntry?.models) {
      const modelSet = new Set<string>();
      for (const rawModel of unpricedEntry.models) {
        if (typeof rawModel !== "string") continue;
        const cleaned = rawModel.trim();
        if (cleaned.length > 0 && !FORBIDDEN_TYPE_KEYS.has(cleaned)) {
          modelSet.add(cleaned);
        }
      }
      th.unpricedModels = [...modelSet].sort();
      for (const m of th.unpricedModels) allUnpricedModels.add(m);
    }

    const frequentUnknown = sortedUnknown.filter((u) => u.count >= UNKNOWN_TYPE_WARN_THRESHOLD);
    const hasUnknownWarn = frequentUnknown.length > 0;
    const isWarn =
      th.unreadableFiles > 0 ||
      th.malformedLines > 0 ||
      th.oversizedLines > 0 ||
      th.droppedUsageLines > 0 ||
      th.unpricedEvents > 0 ||
      hasUnknownWarn;

    th.status = isWarn ? "warn" : "ok";
    if (isWarn) overallWarn = true;

    const label = TOOL_DISPLAY_NAMES[tool];
    if (th.unreadableFiles > 0) {
      warnings.push(
        `${label}: ${nf.format(th.unreadableFiles)} unreadable log ${th.unreadableFiles === 1 ? "file" : "files"} skipped`,
      );
    }
    if (th.droppedUsageLines > 0) {
      warnings.push(
        `${label}: ${nf.format(th.droppedUsageLines)} ${th.droppedUsageLines === 1 ? "line" : "lines"} with token fields could not be parsed (possible log schema change)`,
      );
    }
    const unknownToWarn = th.droppedUsageLines > 0 ? sortedUnknown : frequentUnknown;
    if (unknownToWarn.length > 0) {
      const shown = unknownToWarn
        .slice(0, 3)
        .map((u) => `${sanitizeDisplayToken(u.type)} (${nf.format(u.count)})`)
        .join(", ");
      const extra = unknownToWarn.length > 3 ? `, +${nf.format(unknownToWarn.length - 3)} more` : "";
      warnings.push(
        `${label}: unrecognized record ${unknownToWarn.length === 1 ? "type" : "types"} ${shown}${extra} (possible log schema change)`,
      );
    }
    if (th.malformedLines > 0) {
      warnings.push(
        `${label}: ${nf.format(th.malformedLines)} malformed JSON ${th.malformedLines === 1 ? "line" : "lines"} skipped`,
      );
    }
    if (th.oversizedLines > 0) {
      warnings.push(
        `${label}: ${nf.format(th.oversizedLines)} oversized JSONL ${th.oversizedLines === 1 ? "line" : "lines"} skipped`,
      );
    }
    if (th.unpricedEvents > 0) {
      const [singular, plural] = TOOL_EVENT_NOUNS[tool];
      const noun = th.unpricedEvents === 1 ? singular : plural;
      if (th.unpricedModels.length === 1) {
        warnings.push(
          `${label}: ${nf.format(th.unpricedEvents)} ${noun} used unpriced model ${sanitizeDisplayToken(th.unpricedModels[0]!)} ($0 API value)`,
        );
      } else if (th.unpricedModels.length > 1) {
        const shown = th.unpricedModels.slice(0, 3).map(sanitizeDisplayToken).join(", ");
        const extra = th.unpricedModels.length > 3 ? ` (+${nf.format(th.unpricedModels.length - 3)} more)` : "";
        warnings.push(`${label}: ${nf.format(th.unpricedEvents)} ${noun} used unpriced models ${shown}${extra} ($0 API value)`);
      } else {
        warnings.push(`${label}: ${nf.format(th.unpricedEvents)} ${noun} used unpriced model (unknown) ($0 API value)`);
      }
    }

    totalFilesScanned += th.filesScanned;
    totalUnreadableFiles += th.unreadableFiles;
    totalMalformedLines += th.malformedLines;
    totalOversizedLines += th.oversizedLines;
    totalDroppedUsageLines += th.droppedUsageLines;
  }

  return {
    status: overallWarn ? "warn" : "ok",
    filesScanned: totalFilesScanned,
    unreadableFiles: totalUnreadableFiles,
    malformedLines: totalMalformedLines,
    oversizedLines: totalOversizedLines,
    droppedUsageLines: totalDroppedUsageLines,
    unpricedModels: [...allUnpricedModels].sort(),
    warnings,
    byTool,
  };
}

/**
 * Formats a crisp 1-line parse-health status line for CLI `usage` or dashboard headers,
 * optionally scoped to a single coding agent (`agentFilter`).
 */
export function formatParseHealthLine(summary: ParseHealthSummary, agentFilter?: Tool): string {
  const scoped = agentFilter !== undefined ? summary.byTool[agentFilter] : null;
  const status = scoped ? scoped.status : summary.status;
  const filesScanned = scoped ? scoped.filesScanned : summary.filesScanned;

  if (status === "ok") {
    return `OK · ${nf.format(filesScanned)} log ${filesScanned === 1 ? "file" : "files"} scanned · 0 schema or parse warnings`;
  }

  const unreadableFiles = scoped ? scoped.unreadableFiles : summary.unreadableFiles;
  const droppedUsageLines = scoped ? scoped.droppedUsageLines : summary.droppedUsageLines;
  const malformedLines = scoped ? scoped.malformedLines : summary.malformedLines;
  const oversizedLines = scoped ? scoped.oversizedLines : summary.oversizedLines;
  const unpricedModels = scoped ? scoped.unpricedModels : summary.unpricedModels;
  const unpricedEvents = scoped
    ? scoped.unpricedEvents
    : ALL_TOOLS.reduce((sum, t) => sum + (summary.byTool[t]?.unpricedEvents ?? 0), 0);

  const frequentUnknownSet = new Set<string>();
  const toolsForUnknown: readonly Tool[] = scoped ? [scoped.tool] : ALL_TOOLS;
  for (const t of toolsForUnknown) {
    const toolEntry = summary.byTool[t];
    if (!toolEntry) continue;
    for (const u of toolEntry.unknownTypes) {
      if (u.count >= UNKNOWN_TYPE_WARN_THRESHOLD) {
        frequentUnknownSet.add(u.type);
      }
    }
  }
  const frequentUnknown = [...frequentUnknownSet];

  const parts: string[] = [];
  if (unreadableFiles > 0) {
    parts.push(`${nf.format(unreadableFiles)} unreadable ${unreadableFiles === 1 ? "file" : "files"}`);
  }
  if (droppedUsageLines > 0) {
    parts.push(`${nf.format(droppedUsageLines)} dropped token ${droppedUsageLines === 1 ? "line" : "lines"}`);
  }
  if (malformedLines > 0) {
    parts.push(`${nf.format(malformedLines)} malformed ${malformedLines === 1 ? "line" : "lines"}`);
  }
  if (oversizedLines > 0) {
    parts.push(`${nf.format(oversizedLines)} oversized ${oversizedLines === 1 ? "line" : "lines"}`);
  }
  if (frequentUnknown.length > 0) {
    const shown = frequentUnknown.slice(0, 2).map(sanitizeDisplayToken).join(", ");
    const extra = frequentUnknown.length > 2 ? `, +${nf.format(frequentUnknown.length - 2)} more` : "";
    parts.push(
      `${nf.format(frequentUnknown.length)} unknown record ${frequentUnknown.length === 1 ? "type" : "types"} (${shown}${extra})`,
    );
  }
  if (unpricedModels.length > 0) {
    const shown = unpricedModels.slice(0, 2).map(sanitizeDisplayToken).join(", ");
    const extra = unpricedModels.length > 2 ? `, +${nf.format(unpricedModels.length - 2)} more` : "";
    parts.push(
      `${nf.format(unpricedModels.length)} unpriced ${unpricedModels.length === 1 ? "model" : "models"} (${shown}${extra})`,
    );
  } else if (unpricedEvents > 0) {
    parts.push(`${nf.format(unpricedEvents)} unpriced ${unpricedEvents === 1 ? "event" : "events"}`);
  }

  if (parts.length === 0) {
    const fallbackCount = Math.max(1, summary.warnings.length);
    parts.push(`${nf.format(fallbackCount)} parse ${fallbackCount === 1 ? "warning" : "warnings"}`);
  }

  return `WARN · ${parts.join(", ")}`;
}

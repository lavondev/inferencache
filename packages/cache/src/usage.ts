import { constants as fsConstants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { DEFAULT_RANGE, RANGES, rangeStart, type RangeKey } from "./dashboard-data.ts";
import {
  extractAntigravityFileOp,
  extractClaudeFileOp,
  extractCodexFileOp,
  formatBytes,
  JUMBO_PAYLOAD_BYTES,
  measureClaudeToolResult,
  parseAntigravityGenericPayload,
  type FileAccessRecord,
  type MediaAttachmentRecord,
  type ParsedFileOp,
  type PayloadRecords,
  type ToolOutputRecord,
} from "./diagnostics/payload-bloat.ts";
import { formatSchemaBytes, parseAntigravityMcpServer, type ClaudeSessionShapeRecord } from "./diagnostics/schema-tax.ts";
import {
  carriesTokenCounts,
  createFileParseHealth,
  hasUsageSignal,
  isKnownRecordType,
  looksLikeJsonRecord,
  recordUnknownType,
  formatParseHealthLine,
  summarizeParseHealth,
  type FileParseHealthState,
  type ParseHealthSummary,
} from "./diagnostics/parse-health.ts";
import {
  formatDuration,
  normalizeFilePath,
  parseAntigravityStepDurationMs,
  type FileTouch,
} from "./diagnostics/workflow-metrics.ts";
import { formatGap, formatIdleTtlLabel } from "./diagnostics/cache-forensics.ts";
import {
  categorizeToolError,
  type ErrorAttribution,
  type SubagentLaunch,
} from "./diagnostics/friction-routing.ts";
import type { Usage } from "./parse.ts";
import { costUsd } from "./pricing.ts";
import type { TimelineUnit } from "./report.ts";
import { cleanTitle, messageText, parseAnnotationTitle, parseCodexIndex, pickTitle, promptTitle, type TitleRecord } from "./session-titles.ts";
import { buildInsights, fiveHourBlocks, modelName, type Insights } from "./usage-insights.ts";

// Subscription mode: what Claude Code, Codex and Antigravity used, read from the logs each keeps on this machine.
// Nothing goes through the proxy for this, and nothing leaves the machine. Tokens are priced at API list prices —
// what the same work would have cost without a subscription — and set beside what the plan costs.
//
// Claude Code writes one line per reply to ~/.claude/projects/<folder>/<session>.jsonl (and subagents/*.jsonl under a
// session), with the reply's token counts. It logs a reply once per content block, so the same reply can appear several
// times: replies are counted once by message id. It doesn't log how much of the plan's limits is used, so its 5-hour
// window is estimated from the replies.
//
// Codex writes ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl. Each response's tokens are in a token_usage_record line
// (older logs only have running totals in token_count lines), and token_count lines carry the limits as the plan
// reports them: percent used of the 5-hour and weekly windows, and when each resets.
//
// Antigravity writes ~/.gemini/antigravity/brain/<conversation-id>/.system_generated/logs/transcript.jsonl (alongside
// transcript_full.jsonl, which is skipped to avoid double-counting). Each PLANNER_RESPONSE line logs input_tokens
// (uncached), cache_read_tokens (implicit prefix cache hits), output_tokens, model and tool_calls.

export type Tool = "claude" | "codex" | "antigravity";
export const TOOLS: readonly Tool[] = ["claude", "codex", "antigravity"];
export const TOOL_NAMES: Record<Tool, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FIVE_HOURS = 5 * HOUR;
/** How far back the logs are read: the longest range, and a little more. */
export const LOOKBACK_MS = 92 * DAY;
const CHUNK_BYTES = 4 << 20;
const MAX_JSONL_LINE_BYTES = 16 << 20;
const MAX_CLAUDE_CONFIG_BYTES = 20 << 20;
/** The small files agents keep titles in, beside their logs. */
const MAX_TITLE_FILE_BYTES = 4 << 20;
/** A line that sets a title is short. Longer lines aren't searched for one. */
const MAX_TITLE_LINE_BYTES = 8 << 10;
const MAX_LOG_DIR_DEPTH = 8;
const OPEN_NOFOLLOW_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);

export interface UsageEvent {
  tool: Tool;
  ts: number;
  model: string | null;
  usage: Usage;
  /** Dollars at API list prices, or null when the model isn't in the price table. */
  valueUsd: number | null;
  session: string;
  /** The folder the tool ran in. */
  project: string | null;
  /** Names of tools called on this turn, when logged. */
  tools?: string[];
  /** True when this turn ran inside a subagent session. */
  isSubagent?: boolean;
  /** Parent session id when linked to a parent conversation. */
  parentSession?: string | null;
  /** Request prompt/tool shape hash (Claude Code api-request-shape / api-request), when logged. */
  shapeHash?: string | null;
  /** Internal key identifying this turn within its session for payload alignment. */
  turnKey?: string;
  /** Active git branch when logged (Claude Code per reply, Codex per session). */
  gitBranch?: string | null;
  /** Model thinking duration (Claude Code) or bounded active turn latency (Codex, Antigravity), in ms. */
  thinkingMs?: number;
  /** Tool input streaming duration (Claude Code), in ms. */
  toolStreamMs?: number;
  /** Tool execution duration (Codex, Antigravity), in ms. Parallel calls count once, by the longest. */
  toolExecMs?: number;
  /** Workspace file reads/writes invoked on this turn. */
  fileTouches?: FileTouch[];
  /** Tool errors from the preceding execution step that this recovery turn addressed (never raw error text). */
  errorTools?: ErrorAttribution[];
  /** Antigravity invoke_subagent launches requested on this turn. */
  subagentLaunches?: SubagentLaunch[];
  /** Antigravity: the MCP server behind each MCP call on this turn, when logged. */
  mcpServers?: string[];
  /** Antigravity: true on the conversation's first turn, so a range that starts mid-conversation isn't read as Turn 1. */
  sessionStart?: boolean;
}

/** One of the plan's limits as Codex reported it. */
export interface LimitReading {
  usedPercent: number;
  windowMinutes: number;
  /** When the window resets, in ms since the epoch. */
  resetsAt: number;
}

export interface CodexLimitSnapshot {
  /** When Codex logged it. */
  ts: number;
  plan: string | null;
  primary: LimitReading | null;
  secondary: LimitReading | null;
}

export interface LogSources {
  claude: string[];
  codex: string[];
  antigravity?: string[];
  /** Where Claude Code keeps its account details, which name the plan. */
  claudeConfig: string[];
}

/** Where the tools keep their logs: CLAUDE_CONFIG_DIR, CODEX_HOME and ANTIGRAVITY_HOME when set, otherwise defaults. */
export function defaultSources(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): LogSources {
  const set = (env["CLAUDE_CONFIG_DIR"] ?? "").split(",").map((d) => d.trim()).filter((d) => d !== "");
  const claudeBases = set.length > 0 ? set : [join(home, ".config", "claude"), join(home, ".claude")];
  const codexBase = env["CODEX_HOME"]?.trim() || join(home, ".codex");
  const agBase = env["ANTIGRAVITY_HOME"]?.trim() || join(home, ".gemini", "antigravity");
  return {
    claude: claudeBases.map((d) => join(d, "projects")),
    codex: [join(codexBase, "sessions"), join(codexBase, "archived_sessions")],
    antigravity: [join(agBase, "brain")],
    claudeConfig: [...claudeBases.map((d) => join(d, ".claude.json")), join(home, ".claude.json")],
  };
}

// ---- reading the logs ------------------------------------------------------------------------------------------------

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const tokensOf = (u: Usage): number => u.input + u.output + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;

function parseJson(line: string): Json | null {
  try {
    return obj(JSON.parse(line));
  } catch {
    return null;
  }
}

interface CodexTotals {
  input: number;
  cached: number;
  output: number;
  total: number;
}

function codexTotals(u: Json): CodexTotals {
  const input = num(u["input_tokens"]);
  const output = num(u["output_tokens"]);
  return { input, cached: Math.min(input, num(u["cached_input_tokens"])), output, total: num(u["total_tokens"]) || input + output };
}

interface ClaudeToolUseMeta {
  session: string;
  cwd: string | null;
  ts: number;
  turnKey: string;
  toolName: string;
  fileOp: ParsedFileOp | null;
}

interface ClaudeToolResultMeta {
  session: string;
  cwd: string | null;
  ts: number;
  toolUseId: string | null;
  bytes: number;
  mediaCount: number;
}

interface AgPendingTool {
  toolName: string;
  turnKey: string;
  ts: number;
  fileOpKey: string | null;
  filePath: string | null;
}

/** The turn a Codex call belongs to. Its key is known only once that turn's token record is logged. */
interface CodexTurnRef {
  key: string | null;
}

interface CodexCall {
  name: string;
  ts: number;
  turn: CodexTurnRef;
}

type CodexOpClass = "command" | "patch" | "image";

interface CodexFileOp {
  turn: CodexTurnRef;
  ts: number;
  cwd: string | null;
  callId: string | null;
  toolName: string;
  op: ParsedFileOp;
  bytes?: number;
  /** Commands can be logged twice: as the model's call, and as the item that ran. Items win where a log has them. */
  via: "call" | "item";
  cls: CodexOpClass;
}

interface CodexOutput {
  turn: CodexTurnRef;
  ts: number;
  cwd: string | null;
  toolName: string;
  bytes: number;
  mediaCount: number;
  truncatedBytes: number;
}

interface ClaudeFileSessionState {
  hasShape: boolean;
  firstTs: number | null;
  lastTs: number | null;
  seenShapeHashes: Set<string>;
  declaredTools: Map<string, number>;
  systemBytes: number;
  toolsUsed: Map<string, number>;
  attachments: { ts: number | null; bytes: number; uuid: string | null }[];
}

interface FileState {
  tool: Tool;
  size: number;
  mtimeMs: number;
  /** Bytes read so far. Always the end of a whole line. */
  offset: number;
  /** True while skipping the remainder of an oversized line (> MAX_JSONL_LINE_BYTES). */
  skippingLine: boolean;
  session: string;
  isSubagent: boolean;
  /** Claude Code & Antigravity: replies/steps keyed by message or step id. */
  replies: Map<string, UsageEvent>;
  /** Claude Code: tool_use blocks keyed by tool_use.id for output & file-op matching. */
  claudeToolUses: Map<string, ClaudeToolUseMeta>;
  /** Claude Code: tool_result blocks keyed by tool_use_id for output byte sizing. */
  claudeToolResults: Map<string, ClaudeToolResultMeta>;
  /** Claude Code: lightweight per-session schema, tools-used, and attachment metadata. */
  claudeSessions: Map<string, ClaudeFileSessionState>;
  /** Codex: one event per response, from token_usage_record lines. */
  responses: Map<string, UsageEvent>;
  /** Codex: events worked out from the running totals in token_count lines, for logs without token_usage_record. */
  counted: UsageEvent[];
  /** Codex: tool names seen since the previous usage record. */
  pendingTools: string[];
  total: CodexTotals | null;
  model: string | null;
  cwd: string | null;
  /** Antigravity: directory hints extracted from tool_calls when workspaceUris hasn't appeared. */
  pathHints: string[];
  /** Antigravity: child conversation ids launched via invoke_subagent. */
  childSessions: Set<string>;
  /** Claude Code: latest request prompt/tool shape hash. */
  shapeHash: string | null;
  /** Antigravity: recorded PLANNER_RESPONSE tool_calls count per step_index. */
  agPlannerSteps: Map<string, number>;
  /** Antigravity: tool calls awaiting GENERIC output lines. */
  agPendingTools: AgPendingTool[];
  /** Antigravity: file read/edit ops keyed by `${stepIdx}#${callIdx}`. */
  agFileOps: Map<string, Omit<FileAccessRecord, "project">>;
  /** Antigravity: GENERIC output sizes & media/truncation flags keyed by step_index. */
  agOutputs: Map<string, Omit<ToolOutputRecord, "project"> & { fileOpKey?: string | null }>;
  /** Antigravity: media[] counts on GENERIC lines without paired tool calls. */
  agMediaExtras: Map<string, { ts: number; count: number }>;
  /** Antigravity: most recent timestamp seen on a step. */
  lastAgTs: number | null;
  /** Claude Code: latest gitBranch observed in this file. */
  gitBranch: string | null;
  /** Claude Code: tool_use block ids already merged for fileTouches deduplication. */
  seenToolUseIds: Set<string>;
  /** Antigravity: timestamp of most recent step in this transcript for bounded turn latency. */
  lastStepTs: number | null;
  /** Antigravity: key of the most recent PLANNER_RESPONSE in `replies`. */
  lastReplyKey: string | null;
  /** Antigravity: tool execution ms observed before any PLANNER_RESPONSE. */
  pendingToolExecMs: number;
  /** Claude Code: tool_use id -> tool name for matching tool_result error attributions. */
  claudeTools: Map<string, string>;
  /** Antigravity: tools called on the latest PLANNER_RESPONSE, for attributing subsequent GENERIC/ERROR_MESSAGE errors. */
  lastAgTools: { name: string; isMcp: boolean }[];
  /** Tool errors seen since the previous assistant/planner turn, attached to the next recovery turn. */
  pendingErrorTools: ErrorAttribution[];
  limits: CodexLimitSnapshot | null;
  /** Codex: true once this file's own session_meta was read. A forked log copies its parent's after it. */
  codexMetaSeen: boolean;
  /** Codex & linked sessions: the parent session id from session_meta. */
  parentSession: string | null;
  /** Codex: the turn being built, shared by the calls logged before its token record. */
  codexTurn: CodexTurnRef;
  /** Codex: the last turn logged; commands run after its token record. */
  codexLastTurn: CodexTurnRef | null;
  codexLastEvent: UsageEvent | null;
  codexCalls: Map<string, CodexCall>;
  codexLastCall: CodexCall | null;
  codexOutputs: CodexOutput[];
  codexFileOps: CodexFileOp[];
  codexItemClasses: Set<CodexOpClass>;
  codexItemIds: Set<string>;
  /** Codex: a command item already reported the failure the next tool output describes. */
  codexItemFailed: boolean;
  /** Antigravity: steps whose error was already counted; a step can be logged more than once. */
  agErrorSteps: Set<string>;
  /** What this file says each session is called, keyed like its events. */
  titles: Map<string, TitleRecord>;
  /** The first message a person wrote was found, so later ones aren't looked at. */
  promptFound: boolean;
  health: FileParseHealthState;
}

function sessionFromPath(tool: Tool, path: string): string {
  if (tool === "antigravity") {
    const parts = path.split(sep);
    const sysIdx = parts.lastIndexOf(".system_generated");
    if (sysIdx > 0) return parts[sysIdx - 1]!;
    return basename(dirname(path));
  }
  return basename(path, ".jsonl");
}

function newState(tool: Tool, path: string): FileState {
  return {
    tool,
    size: -1,
    mtimeMs: -1,
    offset: 0,
    skippingLine: false,
    session: sessionFromPath(tool, path),
    isSubagent: tool === "claude" && path.includes(`${sep}subagents${sep}`),
    replies: new Map(),
    claudeToolUses: new Map(),
    claudeToolResults: new Map(),
    claudeSessions: new Map(),
    responses: new Map(),
    counted: [],
    pendingTools: [],
    total: null,
    model: null,
    cwd: null,
    pathHints: [],
    childSessions: new Set(),
    shapeHash: null,
    agPlannerSteps: new Map(),
    agPendingTools: [],
    agFileOps: new Map(),
    agOutputs: new Map(),
    agMediaExtras: new Map(),
    lastAgTs: null,
    gitBranch: null,
    seenToolUseIds: new Set(),
    lastStepTs: null,
    lastReplyKey: null,
    pendingToolExecMs: 0,
    claudeTools: new Map(),
    lastAgTools: [],
    pendingErrorTools: [],
    limits: null,
    codexMetaSeen: false,
    parentSession: null,
    codexTurn: { key: null },
    codexLastTurn: null,
    codexLastEvent: null,
    codexCalls: new Map(),
    codexLastCall: null,
    codexOutputs: [],
    codexFileOps: [],
    codexItemClasses: new Set(),
    codexItemIds: new Set(),
    codexItemFailed: false,
    agErrorSteps: new Set(),
    titles: new Map(),
    promptFound: false,
    health: createFileParseHealth(),
  };
}

interface EventExtra {
  tools?: string[];
  isSubagent?: boolean;
  parentSession?: string | null;
  shapeHash?: string | null;
  turnKey?: string;
  gitBranch?: string | null;
  thinkingMs?: number;
  toolStreamMs?: number;
  toolExecMs?: number;
  fileTouches?: FileTouch[];
  errorTools?: ErrorAttribution[];
  subagentLaunches?: SubagentLaunch[];
  mcpServers?: string[];
  sessionStart?: boolean;
}

function event(
  tool: Tool,
  ts: number,
  model: string | null,
  usage: Usage,
  session: string,
  project: string | null,
  extra: EventExtra = {},
): UsageEvent {
  const out: UsageEvent = { tool, ts, model, usage, valueUsd: costUsd(model, usage, new Date(ts)), session, project };
  if (extra.tools && extra.tools.length > 0) out.tools = extra.tools;
  if (extra.isSubagent) out.isSubagent = true;
  if (extra.parentSession) out.parentSession = extra.parentSession;
  if (extra.shapeHash) out.shapeHash = extra.shapeHash;
  if (extra.turnKey) out.turnKey = extra.turnKey;
  if (extra.gitBranch) out.gitBranch = extra.gitBranch;
  if (extra.thinkingMs && extra.thinkingMs > 0) out.thinkingMs = extra.thinkingMs;
  if (extra.toolStreamMs && extra.toolStreamMs > 0) out.toolStreamMs = extra.toolStreamMs;
  if (extra.toolExecMs && extra.toolExecMs > 0) out.toolExecMs = extra.toolExecMs;
  if (extra.fileTouches && extra.fileTouches.length > 0) out.fileTouches = extra.fileTouches;
  if (extra.errorTools && extra.errorTools.length > 0) out.errorTools = extra.errorTools;
  if (extra.subagentLaunches && extra.subagentLaunches.length > 0) out.subagentLaunches = extra.subagentLaunches;
  if (extra.mcpServers && extra.mcpServers.length > 0) out.mcpServers = extra.mcpServers;
  if (extra.sessionStart) out.sessionStart = true;
  return out;
}

const CLAUDE_READ_TOOLS = new Set(["Read", "NotebookRead"]);
const CLAUDE_WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

function recordClaudeToolIds(message: Json, idMap: Map<string, string>): void {
  const content = message["content"];
  if (!Array.isArray(content)) return;
  for (const item of content) {
    const b = obj(item);
    if (!b || (b["type"] !== "tool_use" && b["type"] !== "server_tool_use")) continue;
    const name = str(b["name"]);
    const id = str(b["id"]);
    if (name && id) idMap.set(id, name);
  }
}

function extractClaudeToolsAndTouches(
  message: Json,
  replyKey: string,
  cwd: string | null,
  seenToolUseIds: Set<string>,
  idMap?: Map<string, string>,
): { names: string[]; touches: FileTouch[] } {
  const content = message["content"];
  if (!Array.isArray(content)) return { names: [], touches: [] };
  const names: string[] = [];
  const touches: FileTouch[] = [];
  for (const item of content) {
    const b = obj(item);
    if (!b || (b["type"] !== "tool_use" && b["type"] !== "server_tool_use")) continue;
    const name = str(b["name"]);
    if (!name) continue;
    names.push(name);
    const toolId = str(b["id"]);
    if (toolId && idMap) idMap.set(toolId, name);
    const op = CLAUDE_READ_TOOLS.has(name) ? "read" : CLAUDE_WRITE_TOOLS.has(name) ? "write" : null;
    if (!op) continue;
    if (toolId) {
      const dedupeKey = `${replyKey}\0${toolId}`;
      if (seenToolUseIds.has(dedupeKey)) continue;
      seenToolUseIds.add(dedupeKey);
    }
    const input = obj(b["input"]);
    const rawPath = str(input?.["file_path"]) ?? str(input?.["notebook_path"]) ?? str(input?.["path"]);
    if (!rawPath) continue;
    const normalized = normalizeFilePath(rawPath, cwd);
    if (normalized) touches.push({ path: normalized, op });
  }
  return { names, touches };
}

function claudeSessionKey(state: FileState, d: Json): string {
  const rawSessionId = str(d["sessionId"]) ?? state.session;
  return state.isSubagent ? `${rawSessionId}:${state.session}` : rawSessionId;
}

function ensureClaudeSession(state: FileState, session: string): ClaudeFileSessionState {
  let rec = state.claudeSessions.get(session);
  if (!rec) {
    rec = {
      hasShape: false,
      firstTs: null,
      lastTs: null,
      seenShapeHashes: new Set(),
      declaredTools: new Map(),
      systemBytes: 0,
      toolsUsed: new Map(),
      attachments: [],
    };
    state.claudeSessions.set(session, rec);
  }
  return rec;
}

function noteSessionTs(rec: ClaudeFileSessionState, ts: number): void {
  if (!Number.isFinite(ts)) return;
  rec.firstTs = rec.firstTs === null ? ts : Math.min(rec.firstTs, ts);
  rec.lastTs = rec.lastTs === null ? ts : Math.max(rec.lastTs, ts);
}

function jsonByteLength(v: unknown): number {
  if (typeof v === "string") return Buffer.byteLength(v, "utf8");
  if (v === undefined || v === null) return 0;
  return Buffer.byteLength(JSON.stringify(v), "utf8");
}

function mapToRecord(map: Map<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of map) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    out[k] = v;
  }
  return out;
}

function claudeToolResultText(v: unknown): string {
  if (typeof v === "string") return v;
  if (!Array.isArray(v)) return "";
  const parts: string[] = [];
  for (const item of v) {
    const b = obj(item);
    if (b && typeof b["text"] === "string") parts.push(b["text"]);
  }
  return parts.join("\n");
}

const hasNumber = (o: Json, keys: readonly string[]): boolean => keys.some((k) => typeof o[k] === "number");

function readClaudeLine(state: FileState, d: Json, line: string): void {
  const type = d["type"];
  if (type === "api-request") {
    const hash = str(d["shapeHash"]);
    if (hash) state.shapeHash = hash;
    return;
  }
  if (type === "api-request-shape") {
    const shapeHash = str(d["shapeHash"]);
    if (shapeHash) state.shapeHash = shapeHash;
    const rec = ensureClaudeSession(state, claudeSessionKey(state, d));
    rec.hasShape = true;
    noteSessionTs(rec, Date.parse(String(d["timestamp"])));
    if (shapeHash) {
      if (rec.seenShapeHashes.has(shapeHash)) return;
      rec.seenShapeHashes.add(shapeHash);
    }
    const shape = obj(d["shape"]);
    if (!shape) return;
    const sysBytes = jsonByteLength(shape["system"]);
    if (sysBytes > rec.systemBytes) rec.systemBytes = sysBytes;
    const tools = shape["tools"];
    if (Array.isArray(tools)) {
      for (const item of tools) {
        if (typeof item === "string" && item !== "") {
          const bytes = Buffer.byteLength(item, "utf8");
          if (bytes > (rec.declaredTools.get(item) ?? 0)) rec.declaredTools.set(item, bytes);
          continue;
        }
        const t = obj(item);
        const name = str(t?.["name"]);
        if (!name || !t) continue;
        const bytes = Buffer.byteLength(JSON.stringify(t), "utf8");
        if (bytes > (rec.declaredTools.get(name) ?? 0)) rec.declaredTools.set(name, bytes);
      }
    }
    return;
  }
  if (type === "tools-used") {
    const tools = d["tools"];
    if (!Array.isArray(tools)) return;
    const rec = ensureClaudeSession(state, claudeSessionKey(state, d));
    noteSessionTs(rec, Date.parse(String(d["timestamp"])));
    for (const item of tools) {
      const name = str(item) ?? str(obj(item)?.["name"]);
      if (name) rec.toolsUsed.set(name, (rec.toolsUsed.get(name) ?? 0) + 1);
    }
    return;
  }
  if (type === "attachment") {
    const rec = ensureClaudeSession(state, claudeSessionKey(state, d));
    const ts = Date.parse(String(d["timestamp"]));
    const attTs = Number.isFinite(ts) ? ts : null;
    if (attTs !== null) noteSessionTs(rec, attTs);
    const att = d["attachment"];
    const bytes = att !== undefined && att !== null ? jsonByteLength(att) : Buffer.byteLength(line, "utf8");
    rec.attachments.push({ ts: attTs, bytes, uuid: str(d["uuid"]) });
    return;
  }
  if (type === "user") {
    state.cwd ??= str(d["cwd"]);
    const m = obj(d["message"]);
    const content = m?.["content"];
    if (!Array.isArray(content)) return;
    const ts = Date.parse(String(d["timestamp"]));
    const session = claudeSessionKey(state, d);
    const uuid = str(d["uuid"]);
    for (let idx = 0; idx < content.length; idx++) {
      const b = obj(content[idx]);
      if (!b || b["type"] !== "tool_result") continue;
      const toolUseId = str(b["tool_use_id"]);
      if (b["is_error"] === true) {
        const name = (toolUseId ? state.claudeTools.get(toolUseId) : null) ?? "unknown";
        const errText = claudeToolResultText(b["content"]);
        state.pendingErrorTools.push({ name, category: categorizeToolError(name, errText) });
      }
      if (Number.isFinite(ts)) {
        const { bytes, mediaCount } = measureClaudeToolResult(b["content"]);
        const resKey = toolUseId ?? (uuid ? `${uuid}#${idx}` : `${session}#res#${state.claudeToolResults.size}`);
        state.claudeToolResults.set(resKey, { session, cwd: state.cwd, ts, toolUseId, bytes, mediaCount });
      }
    }
    return;
  }
  if (type !== "assistant") return;
  const m = obj(d["message"]);
  if (!m) return;
  const model = str(m["model"]);
  if (model === "<synthetic>") return; // Claude Code's own placeholder replies, such as errors: never sent to a model.
  recordClaudeToolIds(m, state.claudeTools);
  const u = obj(m["usage"]);
  const ts = Date.parse(String(d["timestamp"]));
  if (!u || !Number.isFinite(ts) || !hasNumber(u, ["input_tokens", "output_tokens"])) {
    state.health.droppedUsageLines++; // Every reply Claude Code logs has these; without them the format has changed.
    return;
  }
  const write = num(u["cache_creation_input_tokens"]);
  const write1h = Math.min(write, num(obj(u["cache_creation"])?.["ephemeral_1h_input_tokens"]));
  const usage: Usage = {
    input: num(u["input_tokens"]),
    output: num(u["output_tokens"]),
    cacheRead: num(u["cache_read_input_tokens"]),
    cacheWrite5m: write - write1h,
    cacheWrite1h: write1h,
  };
  if (tokensOf(usage) === 0) return;
  const id = str(m["id"]);
  const key = id ? `${id}:${str(d["requestId"]) ?? ""}` : (str(d["uuid"]) ?? `${state.session}#${state.replies.size}`);
  // A session counts under the folder it started in, even after it moves into a subfolder.
  state.cwd ??= str(d["cwd"]);
  const prev = state.replies.get(key);
  const { names: newTools, touches: newTouches } = extractClaudeToolsAndTouches(m, key, state.cwd, state.seenToolUseIds, state.claudeTools);
  const mergedTools = prev?.tools ? [...prev.tools, ...newTools] : newTools;
  const mergedTouches = prev?.fileTouches ? [...prev.fileTouches, ...newTouches] : newTouches;
  const newErrors = state.pendingErrorTools.splice(0);
  const mergedErrors = prev?.errorTools ? [...prev.errorTools, ...newErrors] : newErrors;
  const lineBranch = str(d["gitBranch"]);
  if (lineBranch) state.gitBranch = lineBranch;
  const gitBranch = lineBranch ?? prev?.gitBranch ?? state.gitBranch ?? null;
  const thinkingMs = Math.max(prev?.thinkingMs ?? 0, num(d["thinkingDurationMs"]));
  const toolStreamMs = Math.max(prev?.toolStreamMs ?? 0, num(d["toolInputStreamMs"]));
  const sessionId = str(d["sessionId"]) ?? state.session;
  const resolvedSession = state.isSubagent ? `${sessionId}:${state.session}` : sessionId;
  const content = m["content"];
  if (Array.isArray(content)) {
    for (let idx = 0; idx < content.length; idx++) {
      const b = obj(content[idx]);
      if (!b || (b["type"] !== "tool_use" && b["type"] !== "server_tool_use")) continue;
      const name = str(b["name"]);
      if (!name) continue;
      const useId = str(b["id"]) ?? `${key}#${idx}`;
      const fileOp = extractClaudeFileOp(name, obj(b["input"]));
      state.claudeToolUses.set(useId, {
        session: resolvedSession,
        cwd: state.cwd,
        ts,
        turnKey: key,
        toolName: name,
        fileOp,
      });
    }
  }
  state.replies.set(
    key,
    event("claude", ts, model, usage, resolvedSession, state.cwd, {
      tools: mergedTools,
      isSubagent: state.isSubagent,
      parentSession: state.isSubagent ? sessionId : null,
      shapeHash: str(d["shapeHash"]) ?? prev?.shapeHash ?? state.shapeHash,
      turnKey: key,
      gitBranch,
      thinkingMs,
      toolStreamMs,
      fileTouches: mergedTouches,
      errorTools: mergedErrors,
    }),
  );
}

function limitReading(v: unknown): LimitReading | null {
  const o = obj(v);
  const used = o?.["used_percent"];
  const minutes = o?.["window_minutes"];
  const resets = o?.["resets_at"];
  if (typeof used !== "number" || typeof minutes !== "number" || typeof resets !== "number" || minutes <= 0) return null;
  return { usedPercent: used, windowMinutes: minutes, resetsAt: resets * 1000 };
}

function codexUsage(t: CodexTotals): Usage {
  // OpenAI counts cached prompt tokens inside input_tokens, and reasoning inside output_tokens.
  return { input: t.input - t.cached, output: t.output, cacheRead: t.cached, cacheWrite5m: 0, cacheWrite1h: 0 };
}

/** The session a Codex log was started from: a spawned subagent or reviewer names its parent thread. */
function codexParentSession(meta: Json): string | null {
  const spawn = obj(obj(obj(meta["source"])?.["subagent"])?.["thread_spawn"]);
  return str(meta["parent_thread_id"]) ?? str(meta["parent_session_id"]) ?? str(spawn?.["parent_thread_id"]);
}

const CODEX_WALL_TIME_RE = /^Wall time:?\s*([\d.]+)\s*s(?:econds?)?/m;
const CODEX_EXIT_RE = /^(?:Exit code|Process exited with code):?\s*(\d+)/m;
const CODEX_FAILED_RE = /^(?:Script (?:failed|errored|error)\b|failed to |error:|execution error|exec_command failed|apply_patch (?:verification )?failed|unsupported call)/i;
const CODEX_TRUNCATED_RE = /…(\d+) (tokens|chars) truncated…/g;
/** 130 and 143 mean the command was interrupted or stopped, such as a dev server shut down on purpose. */
const STOPPED_EXIT_CODES = new Set([130, 143]);

interface CodexOutputReading {
  bytes: number;
  mediaCount: number;
  truncatedBytes: number;
  wallMs: number | null;
  failed: boolean;
  text: string;
}

/** Sizes a tool output and reads its exit status and run time from the header Codex puts on it. */
function readCodexOutput(raw: unknown): CodexOutputReading {
  let bytes = 0;
  let mediaCount = 0;
  const parts: string[] = [];
  const add = (text: string): void => {
    bytes += Buffer.byteLength(text, "utf8");
    parts.push(text);
  };
  const content = Array.isArray(raw) || typeof raw === "string" ? raw : (obj(raw)?.["content"] ?? "");
  if (typeof content === "string") add(content);
  else if (Array.isArray(content)) {
    for (const item of content) {
      const b = obj(item);
      // Images are billed by size in pixels, not by the length of their base64, so they are counted and not measured.
      if (b && (b["type"] === "input_image" || b["type"] === "image")) mediaCount++;
      else if (b && typeof b["text"] === "string") add(b["text"]);
    }
  }
  const text = parts.join("\n");
  // Older logs wrap the output: {"output":"…","metadata":{"exit_code":0,"duration_seconds":0.1}}
  const meta = text.startsWith("{") ? obj(parseJson(text)?.["metadata"]) : null;
  const head = text.slice(0, 400);
  const wall = CODEX_WALL_TIME_RE.exec(head);
  const seconds = typeof meta?.["duration_seconds"] === "number" ? meta["duration_seconds"] : wall ? Number(wall[1]) : NaN;
  const exitText = CODEX_EXIT_RE.exec(head);
  const exit = typeof meta?.["exit_code"] === "number" ? meta["exit_code"] : exitText ? Number(exitText[1]) : 0;
  let truncatedBytes = 0;
  for (const m of text.matchAll(CODEX_TRUNCATED_RE)) truncatedBytes += Number(m[1]) * (m[2] === "tokens" ? 4 : 1);
  return {
    bytes,
    mediaCount,
    truncatedBytes,
    wallMs: Number.isFinite(seconds) ? seconds * 1000 : null,
    failed: (exit !== 0 && !STOPPED_EXIT_CODES.has(exit)) || obj(raw)?.["success"] === false || CODEX_FAILED_RE.test(head),
    text,
  };
}

const boundedMs = (ms: number): number => (ms > 0 && ms <= MAX_ACTIVE_TURN_MS ? ms : 0);

function noteStep(state: FileState, ts: number): void {
  if (Number.isFinite(ts)) state.lastStepTs = state.lastStepTs === null ? ts : Math.max(state.lastStepTs, ts);
}

function addCodexFileOps(
  state: FileState,
  turn: CodexTurnRef,
  ts: number,
  from: Pick<CodexFileOp, "callId" | "toolName" | "via"> & { cls?: CodexOpClass },
  ops: readonly ParsedFileOp[],
  bytes?: number,
): void {
  if (!Number.isFinite(ts)) return;
  for (const op of ops) {
    const cls = from.cls ?? (op.kind === "edit" ? "patch" : "command");
    state.codexFileOps.push({
      turn, ts, cwd: state.cwd, callId: from.callId, toolName: from.toolName, op, via: from.via, cls,
      ...(bytes !== undefined && ops.length === 1 && op.kind === "read" ? { bytes } : {}),
    });
  }
}

/** A command, patch or image view as it ran, which Codex logs after the response that asked for it. */
function readCodexItem(state: FileState, item: Json, ts: number): void {
  const kind = str(item["type"]);
  const id = str(item["id"]) ?? str(item["call_id"]);
  if (id) {
    if (state.codexItemIds.has(id)) return;
    state.codexItemIds.add(id);
  }
  const turn = state.codexLastTurn ?? state.codexTurn;
  const toolName = state.codexLastCall?.name ?? "shell";
  if (kind === "CommandExecution" || kind === "exec_command_end") {
    state.codexItemClasses.add("command");
    const output = str(item["aggregated_output"]) ?? "";
    const cwd = str(item["cwd"]) ?? state.cwd;
    const { ops } = extractCodexFileOp("shell", { command: item["command"] }, cwd);
    addCodexFileOps(state, turn, ts, { callId: null, toolName, via: "item" }, ops, Buffer.byteLength(output, "utf8"));
    const exit = item["exit_code"];
    // An exit code of 1 with no output is how grep and diff say "nothing found", not a failure to recover from.
    if (typeof exit === "number" && exit !== 0 && !STOPPED_EXIT_CODES.has(exit) && !(exit === 1 && output.trim() === "")) {
      state.pendingErrorTools.push({ name: toolName, category: categorizeToolError(toolName, `${output.slice(0, 4000)}\nexit code ${exit}`) });
      state.codexItemFailed = true;
    }
    return;
  }
  if (kind === "FileChange" || kind === "patch_apply_end") {
    state.codexItemClasses.add("patch");
    const changes = item["changes"];
    const paths = Array.isArray(changes) ? changes.map((c) => str(obj(c)?.["path"])) : Object.keys(obj(changes) ?? {});
    const ops: ParsedFileOp[] = [];
    for (const raw of paths) {
      const path = raw ? normalizeFilePath(raw, state.cwd) : null;
      if (path) ops.push({ kind: "edit", path, rangeKey: "", isWholeFile: false, isMedia: false });
    }
    addCodexFileOps(state, turn, ts, { callId: null, toolName: "apply_patch", via: "item" }, ops);
    if (item["success"] === false || item["status"] === "failed") {
      state.pendingErrorTools.push({ name: "apply_patch", category: categorizeToolError("apply_patch", str(item["stderr"]) ?? "") });
      state.codexItemFailed = true;
    }
    return;
  }
  if (kind === "ImageView") {
    state.codexItemClasses.add("image");
    const { ops } = extractCodexFileOp("view_image", { path: item["path"] }, state.cwd);
    addCodexFileOps(state, turn, ts, { callId: null, toolName: "view_image", via: "item", cls: "image" }, ops);
  }
}

function readCodexCall(state: FileState, p: Json, ts: number): void {
  const name = str(p["name"]) ?? (p["type"] === "local_shell_call" ? "local_shell_call" : null);
  if (!name) return;
  state.pendingTools.push(name);
  const call: CodexCall = { name, ts, turn: state.codexTurn };
  const callId = str(p["call_id"]);
  if (callId) state.codexCalls.set(callId, call);
  state.codexLastCall = call;
  const { ops } = extractCodexFileOp(name, p["arguments"] ?? p["input"] ?? p, state.cwd);
  addCodexFileOps(state, call.turn, ts, { callId, toolName: name, via: "call", ...(name === "view_image" ? { cls: "image" as const } : {}) }, ops);
}

function readCodexCallOutput(state: FileState, p: Json, ts: number): void {
  const callId = str(p["call_id"]);
  const call = callId ? state.codexCalls.get(callId) : undefined;
  const turn = call?.turn ?? state.codexLastTurn ?? state.codexTurn;
  const toolName = call?.name ?? "unknown";
  const out = readCodexOutput(p["output"]);
  if (out.failed && !state.codexItemFailed) {
    state.pendingErrorTools.push({ name: toolName, category: categorizeToolError(toolName, out.text.slice(0, 4000)) });
  }
  state.codexItemFailed = false;
  if (!Number.isFinite(ts)) return;
  state.codexOutputs.push({ turn, ts, cwd: state.cwd, toolName, bytes: out.bytes, mediaCount: out.mediaCount, truncatedBytes: out.truncatedBytes });
  if (callId) {
    const ops = state.codexFileOps.filter((f) => f.callId === callId);
    if (ops.length === 1 && ops[0]!.op.kind === "read") ops[0]!.bytes = out.bytes;
  }
  // Codex's own run time leaves out the wait for an approval; the gap between the two lines doesn't.
  const execMs = boundedMs(out.wallMs ?? (call && Number.isFinite(call.ts) ? ts - call.ts : 0));
  if (execMs > 0) {
    const last = state.codexLastEvent;
    if (last && last.turnKey === turn.key) last.toolExecMs = Math.max(last.toolExecMs ?? 0, execMs);
    else state.pendingToolExecMs = Math.max(state.pendingToolExecMs, execMs);
  }
  noteStep(state, ts);
}

/** Builds the event for a finished Codex turn, taking the calls, errors and waiting logged since the one before it. */
function finishCodexTurn(state: FileState, ts: number, model: string | null, usage: Usage, turnKey: string): UsageEvent {
  const turn = state.codexTurn;
  turn.key = turnKey;
  state.codexLastTurn = turn;
  state.codexTurn = { key: null };
  const e = event("codex", ts, model, usage, state.session, state.cwd, {
    tools: state.pendingTools.splice(0),
    isSubagent: state.isSubagent,
    parentSession: state.parentSession,
    gitBranch: state.gitBranch,
    turnKey,
    thinkingMs: state.lastStepTs !== null ? boundedMs(ts - state.lastStepTs) : 0,
    toolExecMs: state.pendingToolExecMs,
    errorTools: state.pendingErrorTools.splice(0),
  });
  state.pendingToolExecMs = 0;
  noteStep(state, ts);
  state.codexLastEvent = e;
  return e;
}

function readCodexLine(state: FileState, d: Json): void {
  const p = obj(d["payload"]);
  if (!p) return;
  const ts = Date.parse(String(d["timestamp"]));
  switch (d["type"]) {
    case "session_meta":
      if (state.codexMetaSeen) return;
      state.codexMetaSeen = true;
      state.session = str(p["id"]) ?? str(p["session_id"]) ?? state.session;
      state.cwd = str(p["cwd"]) ?? state.cwd;
      state.gitBranch = str(obj(p["git"])?.["branch"]);
      state.parentSession = codexParentSession(p);
      state.isSubagent = state.parentSession !== null || p["source"] === "subagent" || obj(p["source"])?.["subagent"] !== undefined;
      return;
    case "turn_context":
      state.model = str(p["model"]) ?? state.model;
      state.cwd = str(p["cwd"]) ?? state.cwd;
      return;
    case "response_item":
      switch (p["type"]) {
        case "function_call":
        case "custom_tool_call":
        case "local_shell_call":
          readCodexCall(state, p, ts);
          return;
        case "function_call_output":
        case "custom_tool_call_output":
          readCodexCallOutput(state, p, ts);
          return;
      }
      return;
    case "token_usage_record": {
      const u = obj(p["usage"]);
      if (!u || !Number.isFinite(ts) || !hasNumber(u, ["input_tokens", "output_tokens"])) {
        state.health.droppedUsageLines++;
        return;
      }
      const usage = codexUsage(codexTotals(u));
      if (tokensOf(usage) === 0) return;
      const key = str(p["response_id"]) ?? `#${state.responses.size}`;
      const model = str(p["model"]) ?? state.model;
      const prev = state.responses.get(key);
      if (prev) {
        // The same response, logged again: its tools, errors and waiting are already on it.
        prev.usage = usage;
        prev.valueUsd = costUsd(prev.model, usage, new Date(prev.ts));
        return;
      }
      state.responses.set(key, finishCodexTurn(state, ts, model, usage, key));
      return;
    }
    case "event_msg": {
      if (p["type"] === "task_started" || p["type"] === "user_message") {
        noteStep(state, ts); // The time since the last turn was the user's, not the model's.
        return;
      }
      if (p["type"] === "item_completed") {
        const item = obj(p["item"]);
        if (item) readCodexItem(state, item, ts);
        return;
      }
      if (p["type"] === "exec_command_end" || p["type"] === "patch_apply_end") {
        readCodexItem(state, p, ts);
        return;
      }
      if (p["type"] !== "token_count" || !Number.isFinite(ts)) return;
      const limits = obj(p["rate_limits"]);
      if (limits) {
        state.limits = { ts, plan: str(limits["plan_type"]), primary: limitReading(limits["primary"]), secondary: limitReading(limits["secondary"]) };
      }
      const info = obj(p["info"]);
      if (!info) return; // Limits only.
      const total = obj(info["total_token_usage"]);
      const last = obj(info["last_token_usage"]);
      if (!hasNumber(total ?? last ?? {}, ["input_tokens", "output_tokens"])) {
        state.health.droppedUsageLines++;
        return;
      }
      let delta: CodexTotals;
      if (total) {
        const now = codexTotals(total);
        const before = state.total;
        state.total = now;
        if (before && now.total === before.total) return; // The same totals, logged again.
        const grew = before !== null && now.input >= before.input && now.cached >= before.cached && now.output >= before.output;
        delta = grew
          ? { input: now.input - before.input, cached: now.cached - before.cached, output: now.output - before.output, total: now.total - before.total }
          : now; // The first totals, or they started again.
        delta.cached = Math.min(delta.cached, delta.input);
      } else {
        delta = codexTotals(last!);
      }
      const usage = codexUsage(delta);
      // Logs with token_usage_record lines repeat each response here; only logs without them are counted this way.
      if (tokensOf(usage) > 0 && state.responses.size === 0) {
        state.counted.push(finishCodexTurn(state, ts, state.model, usage, `#${state.counted.length}`));
      }
      return;
    }
  }
}

function unquoteArg(v: unknown): string | null {
  const raw = str(v);
  if (!raw) return null;
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return str(parsed);
    } catch {
      return raw.slice(1, -1);
    }
  }
  return raw;
}

const WINDOWS_ABS_RE = /^[A-Za-z]:\//;

function normalizeSlashes(p: string): string {
  return p.replace(/\\/g, "/");
}

function isProjectPath(p: string): boolean {
  const s = normalizeSlashes(p);
  if (!s.startsWith("/") && !WINDOWS_ABS_RE.test(s)) return false;
  const lower = s.toLowerCase();
  if (
    lower.includes("/.gemini/") ||
    lower.startsWith("/tmp/") ||
    lower.startsWith("/private/tmp/") ||
    lower.startsWith("/var/folders/") ||
    lower.includes("/appdata/local/temp/")
  ) {
    return false;
  }
  return true;
}

function inferProjectFromHints(hints: readonly string[]): string | null {
  if (hints.length === 0) return null;
  const normalized = hints.map((h) => normalizeSlashes(h));
  const split = normalized.map((h) => h.split("/").filter(Boolean));
  let prefix = split[0]!;
  for (let i = 1; i < split.length; i++) {
    const cur = split[i]!;
    let k = 0;
    while (k < prefix.length && k < cur.length && prefix[k] === cur[k]) k++;
    prefix = prefix.slice(0, k);
  }
  const isWin = WINDOWS_ABS_RE.test(normalized[0]!);
  // Keep common ancestor if it's more specific than /Users/<me>, /home/<me>, or C:/Users/<me>.
  if (isWin && prefix.length >= 4) return prefix.join("/");
  if (!isWin && prefix.length >= 3) return `/${prefix.join("/")}`;
  // Otherwise pick the most frequent directory hint.
  const counts = new Map<string, number>();
  for (const h of normalized) counts.set(h, (counts.get(h) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

const WORKSPACE_URI_RE = /"workspaceUris"\s*:\s*\[\s*"file:\/\/([^"]+)"/;
const CHILD_CONV_RE = /"conversationId"\s*:\s*"([^"]+)"/;
const MAX_ACTIVE_TURN_MS = 5 * MINUTE;
const AG_READ_TOOLS = new Set(["read_file", "view_file"]);
const AG_WRITE_TOOLS = new Set(["edit_file", "write_file", "replace_file_content", "multi_replace_file_content", "write_to_file"]);
const AG_ERROR_RE = /Command exited with code [1-9]|Encountered error in tool validation|EPERM:|ENOENT:|timed out|Error:|FAIL\s+/m;
const AG_EXEC_RE = /Command exited with code [1-9]|FAIL\s+/m;
const AG_FS_RE = /EPERM:|ENOENT:/;
const AG_TIMING_PREFIX_RE = /^(?:Created At:[^\r\n]*\r?\n)?(?:Completed At:[^\r\n]*\r?\n)?/;
const AG_SUCCESS_PREFIX_RE =
  /^(?:Command exited with code 0\b|Showing lines |Partial read \(|Showing binary file|Made \d+ replacement|Applied \d+ edit|Created file\.|Created the following subagent:|OK(?:\r?\n|$))/;

/** Returns error text from an Antigravity GENERIC tool result, ignoring successful file reads and exit-0 commands. */
function antigravityGenericErrorText(content: string): string | null {
  const body = content.replace(AG_TIMING_PREFIX_RE, "").trimStart();
  if (!body || AG_SUCCESS_PREFIX_RE.test(body)) return null;
  return AG_ERROR_RE.test(body) ? body : null;
}

function matchAntigravityErrorTool(
  lastTools: readonly { name: string; isMcp: boolean }[],
  text: string,
): { name: string; isMcp: boolean } {
  if (lastTools.length === 0) return { name: "planner", isMcp: false };
  if (lastTools.length === 1) return lastTools[0]!;
  if (AG_EXEC_RE.test(text)) {
    const hit = lastTools.find((t) => /^(?:run_command|command_status|bash)$/i.test(t.name));
    if (hit) return hit;
  }
  if (AG_FS_RE.test(text)) {
    const hit = lastTools.find((t) => /^(?:run_command|read_file|edit_file|write_file|list_dir|find_by_name|grep_search)$/i.test(t.name));
    if (hit) return hit;
  }
  if (/\bmcp\b/i.test(text)) {
    const hit = lastTools.find((t) => t.isMcp);
    if (hit) return hit;
  }
  return lastTools[0]!;
}

function readAntigravityLine(state: FileState, d: Json): void {
  const content = str(d["content"]);
  if (content) {
    if (!state.cwd) {
      const wm = WORKSPACE_URI_RE.exec(content);
      if (wm?.[1]) {
        let decoded: string;
        try {
          decoded = decodeURIComponent(wm[1]);
        } catch {
          decoded = wm[1];
        }
        // Windows file URIs look like file:///C:/Users/... -> strip leading slash before drive letter.
        state.cwd = /^\/[A-Za-z]:\//.test(decoded) ? decoded.slice(1) : decoded;
      }
    }
    if (content.includes("conversationId") && content.includes("logAbsoluteUri")) {
      const cm = CHILD_CONV_RE.exec(content);
      if (cm?.[1] && cm[1] !== state.session) state.childSessions.add(cm[1]);
    }
  }
  const lineTs = Date.parse(String(d["created_at"]));
  if (d["type"] === "ERROR_MESSAGE") {
    if (Number.isFinite(lineTs)) {
      state.lastStepTs = state.lastStepTs === null ? lineTs : Math.max(state.lastStepTs, lineTs);
    }
    const errText = str(d["error"]) ?? content ?? "";
    const matched = matchAntigravityErrorTool(state.lastAgTools, errText);
    state.pendingErrorTools.push({ name: matched.name, category: categorizeToolError(matched.name, errText, matched.isMcp) });
    return;
  }
  if (d["type"] === "GENERIC") {
    let stepEndTs: number | null = Number.isFinite(lineTs) ? lineTs : null;
    if (content) {
      const dur = parseAntigravityStepDurationMs(content);
      if (dur) {
        if (dur.durationMs > 0) {
          // Parallel tool calls in one turn overlap in wall-clock time; take the max rather than summing.
          const prevReply = state.lastReplyKey ? state.replies.get(state.lastReplyKey) : undefined;
          if (prevReply && state.lastReplyKey) {
            state.replies.set(state.lastReplyKey, { ...prevReply, toolExecMs: Math.max(prevReply.toolExecMs ?? 0, dur.durationMs) });
          } else {
            state.pendingToolExecMs = Math.max(state.pendingToolExecMs, dur.durationMs);
          }
        }
        stepEndTs = Number.isFinite(lineTs) ? Math.max(dur.completedMs, lineTs) : dur.completedMs;
      }
    }
    const stepKey = typeof d["step_index"] === "number" ? String(d["step_index"]) : null;
    if (stepKey === null || !state.agErrorSteps.has(stepKey)) {
      // A failed step says so in its status; older logs only show it in the output text.
      const failed = d["status"] === "ERROR" || d["status"] === "INVALID";
      const errBody = failed ? (str(d["error"]) ?? content ?? "") : content ? antigravityGenericErrorText(content) : null;
      if (errBody !== null) {
        if (stepKey !== null) state.agErrorSteps.add(stepKey);
        const explicitTool = str(d["tool_name"]) ?? str(d["name"]);
        // Outputs come back in the order the tools were called, so a failed step names its own tool.
        const firstLog = stepKey === null || !state.agOutputs.has(stepKey);
        const paired = failed && firstLog ? state.lastAgTools[state.lastAgTools.length - state.agPendingTools.length] : undefined;
        const matched = paired ?? (explicitTool
          ? { name: explicitTool, isMcp: explicitTool === "call_mcp_tool" || explicitTool.startsWith("mcp_") || explicitTool.startsWith("mcp__") }
          : matchAntigravityErrorTool(state.lastAgTools, errBody));
        state.pendingErrorTools.push({ name: matched.name, category: categorizeToolError(matched.name, errBody, matched.isMcp) });
      }
    }
    if (stepEndTs !== null) {
      state.lastStepTs = state.lastStepTs === null ? stepEndTs : Math.max(state.lastStepTs, stepEndTs);
    }

    const ts = Number.isFinite(lineTs) ? lineTs : (state.agPendingTools[0]?.ts ?? state.lastAgTs);
    if (ts === null || !Number.isFinite(ts)) return;
    state.lastAgTs = ts;
    const stepIdx = typeof d["step_index"] === "number" ? String(d["step_index"]) : `#g${state.agOutputs.size + state.agMediaExtras.size}`;
    const payload = parseAntigravityGenericPayload(d);
    const existing = state.agOutputs.get(stepIdx);
    if (existing) {
      existing.bytes = payload.bytes;
      if (payload.truncated) {
        existing.truncated = true;
        existing.truncatedBytes = payload.truncatedBytes;
      } else {
        delete existing.truncated;
        delete existing.truncatedBytes;
      }
      if (payload.mediaCount > 0) existing.mediaCount = payload.mediaCount;
      else delete existing.mediaCount;
      if (existing.fileOpKey) {
        const op = state.agFileOps.get(existing.fileOpKey);
        if (op) op.bytes = payload.bytes;
      }
      return;
    }
    const pending = state.agPendingTools.shift();
    if (pending) {
      state.agOutputs.set(stepIdx, {
        tool: "antigravity",
        session: state.session,
        ts,
        turnKey: pending.turnKey,
        toolName: pending.toolName,
        bytes: payload.bytes,
        ...(payload.truncated ? { truncated: true, truncatedBytes: payload.truncatedBytes } : {}),
        ...(payload.mediaCount > 0 ? { mediaCount: payload.mediaCount } : {}),
        ...(pending.filePath ? { filePath: pending.filePath } : {}),
        fileOpKey: pending.fileOpKey,
      });
      if (pending.fileOpKey) {
        const op = state.agFileOps.get(pending.fileOpKey);
        if (op) op.bytes = payload.bytes;
      }
      return;
    }
    const explicitTool = str(d["tool_name"]) ?? str(d["name"]);
    if (d["source"] !== "USER" && (explicitTool || payload.truncated || payload.mediaCount > 0 || payload.bytes >= JUMBO_PAYLOAD_BYTES)) {
      state.agOutputs.set(stepIdx, {
        tool: "antigravity",
        session: state.session,
        ts,
        toolName: explicitTool ?? "GENERIC",
        bytes: payload.bytes,
        ...(payload.truncated ? { truncated: true, truncatedBytes: payload.truncatedBytes } : {}),
        ...(payload.mediaCount > 0 ? { mediaCount: payload.mediaCount } : {}),
        fileOpKey: null,
      });
    } else if (payload.mediaCount > 0) {
      state.agMediaExtras.set(stepIdx, { ts, count: payload.mediaCount });
    }
    return;
  }
  if (d["type"] !== "PLANNER_RESPONSE") {
    if (Number.isFinite(lineTs)) {
      state.lastStepTs = state.lastStepTs === null ? lineTs : Math.max(state.lastStepTs, lineTs);
    }
    return;
  }
  const hasTokens = hasNumber(d, ["input_tokens", "output_tokens", "cache_read_tokens"]);
  if (!Number.isFinite(lineTs) || (!hasTokens && d["status"] === "DONE")) state.health.droppedUsageLines++;
  if (!Number.isFinite(lineTs)) return;
  const ts = lineTs;
  state.lastAgTs = ts;
  const rawCalls = Array.isArray(d["tool_calls"]) ? d["tool_calls"] : [];
  const tools: string[] = [];
  const agTools: { name: string; isMcp: boolean }[] = [];
  const subagentLaunches: SubagentLaunch[] = [];
  const mcpServers: string[] = [];
  const fileTouches: FileTouch[] = [];
  const pathCandidates: string[] = [];
  for (let callIdx = 0; callIdx < rawCalls.length; callIdx++) {
    const c = obj(rawCalls[callIdx]);
    const name = str(c?.["name"]);
    if (!name) continue;
    tools.push(name);
    const args = obj(c?.["args"]);
    const isMcp = name === "call_mcp_tool" || name.startsWith("mcp_") || name.startsWith("mcp__");
    const mcpToolName = name === "call_mcp_tool" ? unquoteArg(args?.["ToolName"] ?? args?.["toolName"]) : null;
    agTools.push({ name: mcpToolName ?? name, isMcp });
    const server = isMcp ? parseAntigravityMcpServer(name, unquoteArg(args?.["ServerName"] ?? args?.["serverName"])) : null;
    if (server) mcpServers.push(server);
    if (name === "invoke_subagent") {
      const subModel = (unquoteArg(args?.["Model"] ?? args?.["model"]) ?? "inherit").trim().toLowerCase() || "inherit";
      const typeName = (unquoteArg(args?.["TypeName"] ?? args?.["typeName"]) ?? "unknown").trim() || "unknown";
      subagentLaunches.push({ model: subModel, typeName });
    }
    if (args) {
      if (!state.cwd) {
        for (const k of ["Cwd", "cwd", "DirectoryPath", "SearchPath"]) {
          const p = unquoteArg(args[k]);
          if (p && isProjectPath(p)) pathCandidates.push(p);
        }
        for (const k of ["Path", "path", "TargetFile", "AbsolutePath"]) {
          const p = unquoteArg(args[k]);
          if (p && isProjectPath(p)) pathCandidates.push(dirname(p));
        }
      }
      const op = AG_READ_TOOLS.has(name) ? "read" : AG_WRITE_TOOLS.has(name) ? "write" : null;
      if (op) {
        for (const k of ["Path", "path", "TargetFile", "AbsolutePath"]) {
          const raw = unquoteArg(args[k]);
          if (!raw) continue;
          const normalized = normalizeFilePath(raw, state.cwd);
          if (normalized) fileTouches.push({ path: normalized, op });
          break;
        }
      }
    }
  }
  state.lastAgTools = agTools;
  // Antigravity logs uncached input_tokens separately from cache_read_tokens.
  const usage: Usage = {
    input: num(d["input_tokens"]),
    output: num(d["output_tokens"]),
    cacheRead: num(d["cache_read_tokens"]),
    cacheWrite5m: 0,
    cacheWrite1h: 0,
  };
  if (tokensOf(usage) === 0) return;
  if (!state.cwd && pathCandidates.length > 0) state.pathHints.push(...pathCandidates);
  const model = str(d["model"]);
  const stepIdx = typeof d["step_index"] === "number" ? String(d["step_index"]) : `#${state.replies.size}`;
  const prevCallCount = state.agPlannerSteps.get(stepIdx);
  const recordPayloadOps = prevCallCount === undefined || (prevCallCount === 0 && rawCalls.length > 0);
  if (recordPayloadOps) {
    state.agPlannerSteps.set(stepIdx, rawCalls.length);
    state.agPendingTools = [];
    for (let callIdx = 0; callIdx < rawCalls.length; callIdx++) {
      const c = obj(rawCalls[callIdx]);
      const name = str(c?.["name"]);
      if (!name) continue;
      const args = obj(c?.["args"]);
      const fileOp = extractAntigravityFileOp(name, args, unquoteArg);
      let fileOpKey: string | null = null;
      if (fileOp) {
        fileOpKey = `${stepIdx}#${callIdx}`;
        state.agFileOps.set(fileOpKey, {
          tool: "antigravity",
          session: state.session,
          ts,
          kind: fileOp.kind,
          toolName: name,
          path: fileOp.path,
          rangeKey: fileOp.rangeKey,
          isWholeFile: fileOp.isWholeFile,
          isMedia: fileOp.isMedia,
        });
      }
      state.agPendingTools.push({
        toolName: name,
        turnKey: stepIdx,
        ts,
        fileOpKey,
        filePath: fileOp?.kind === "read" ? fileOp.path : null,
      });
    }
  }
  const prev = state.replies.get(stepIdx);
  let thinkingMs = prev?.thinkingMs ?? 0;
  let toolExecMs = prev?.toolExecMs ?? 0;
  if (!prev) {
    const delta = state.lastStepTs !== null && ts > state.lastStepTs ? ts - state.lastStepTs : 0;
    thinkingMs = delta > 0 && delta <= MAX_ACTIVE_TURN_MS ? delta : 0;
    toolExecMs = state.pendingToolExecMs;
    state.pendingToolExecMs = 0;
    state.lastStepTs = state.lastStepTs === null ? ts : Math.max(state.lastStepTs, ts);
    state.lastReplyKey = stepIdx;
  }
  const newErrors = state.pendingErrorTools.splice(0);
  const mergedErrors = prev?.errorTools ? [...prev.errorTools, ...newErrors] : newErrors;
  const mergedLaunches = subagentLaunches.length > 0 ? subagentLaunches : prev?.subagentLaunches;
  state.replies.set(
    stepIdx,
    event("antigravity", ts, model, usage, state.session, state.cwd, {
      tools,
      turnKey: stepIdx,
      thinkingMs,
      toolExecMs,
      fileTouches,
      errorTools: mergedErrors,
      mcpServers,
      sessionStart: prev ? prev.sessionStart === true : state.replies.size === 0,
      ...(mergedLaunches ? { subagentLaunches: mergedLaunches } : {}),
    }),
  );
}

/** Whether a line may set a title or hold the first message. Lines are searched for a message only until one is found. */
function mayHoldTitle(state: FileState, line: Buffer): boolean {
  if (state.tool === "claude" && line.length <= MAX_TITLE_LINE_BYTES && line.includes('-title"')) return true;
  if (state.promptFound) return false;
  return line.includes(state.tool === "antigravity" ? '"USER_INPUT"' : '"user"');
}

function readTitleLine(state: FileState, d: Json): void {
  const session = state.tool === "claude" ? claudeSessionKey(state, d) : state.session;
  let text: string | null = null;
  if (state.tool === "claude") {
    if (d["type"] === "custom-title" || d["type"] === "ai-title") {
      // An empty name clears the one before it.
      const kind = d["type"] === "custom-title" ? "custom" : "ai";
      const title = cleanTitle(kind === "custom" ? d["customTitle"] : d["aiTitle"]);
      const rec: TitleRecord = { ...state.titles.get(session) };
      if (title) rec[kind] = title;
      else delete rec[kind];
      state.titles.set(session, rec);
      return;
    }
    // Skills, command output and compaction summaries are logged as the user's messages too, but nobody typed them.
    const origin = str(obj(d["origin"])?.["kind"]);
    if (d["type"] !== "user" || d["isMeta"] === true || d["isCompactSummary"] === true || (origin !== null && origin !== "human")) return;
    if (d["isSidechain"] === true && !state.isSubagent) return;
    text = messageText(obj(d["message"])?.["content"]);
  } else if (state.tool === "codex") {
    const p = obj(d["payload"]);
    if (d["type"] === "response_item" && p?.["type"] === "message" && p["role"] === "user") text = messageText(p["content"]);
  } else if (d["type"] === "USER_INPUT") {
    text = str(d["content"]);
  }
  const prompt = text === null ? null : promptTitle(text);
  if (prompt === null) return;
  state.promptFound = true;
  state.titles.set(session, { ...state.titles.get(session), prompt });
}

const MARKERS: Record<Tool, readonly string[]> = {
  claude: ['"usage"', '"api-request-shape"', '"api-request"', '"tool_result"', '"tools-used"', '"attachment"', '"is_error"', '"tool_use"'],
  codex: ['"token_usage_record"', '"token_count"', '"turn_context"', '"session_meta"', '"function_call"', '"custom_tool_call"',
    '"function_call_output"', '"custom_tool_call_output"', '"local_shell_call"',
    '"task_started"', '"user_message"', '"exec_command_end"', '"patch_apply_end"',
    '"CommandExecution"', '"FileChange"', '"ImageView"',
  ],
  // workspaceUris and conversationId appear inside JSON-escaped content strings (\"workspaceUris\").
  antigravity: [
    '"PLANNER_RESPONSE"',
    '"GENERIC"',
    '"ERROR_MESSAGE"',
    '"USER_INPUT"',
    "workspaceUris",
    "conversationId",
    "Created At:",
  ],
};

function isWholeJson(bytes: Buffer): boolean {
  try {
    JSON.parse(bytes.toString("utf8"));
    return true;
  } catch {
    return false;
  }
}

/** Reads what was added to a log since the last read. Only lines that may hold usage are parsed. */
async function readAppended(path: string, state: FileState, size: number): Promise<void> {
  const markers = MARKERS[state.tool];
  const health = state.health;
  const visit = (line: Buffer): void => {
    if (line.length === 0 || (line.length === 1 && line[0] === 13)) return;
    health.totalLines++;
    const candidate = markers.some((m) => line.includes(m));
    const titled = mayHoldTitle(state, line);
    if (!candidate && !titled && !hasUsageSignal(line)) {
      if (!looksLikeJsonRecord(line)) health.malformedLines++;
      return;
    }
    const text = line.toString("utf8");
    const d = parseJson(text);
    if (!d) {
      health.malformedLines++;
      return;
    }
    if (!isKnownRecordType(state.tool, d["type"])) {
      // A type that isn't known matters when it holds token counts: that work is missing from every total.
      const uncounted = carriesTokenCounts(d);
      if (uncounted) health.droppedUsageLines++;
      if (uncounted || state.tool === "antigravity") recordUnknownType(health, d["type"]);
    }
    if (titled) readTitleLine(state, d);
    if (!candidate) return;
    health.matchedLines++;
    if (state.tool === "claude") readClaudeLine(state, d, text);
    else if (state.tool === "codex") readCodexLine(state, d);
    else readAntigravityLine(state, d);
  };
  const handle = await open(path, OPEN_NOFOLLOW_FLAGS);
  try {
    const fdInfo = await handle.stat();
    if (!fdInfo.isFile()) return;
    let pos = state.offset;
    let carry = Buffer.alloc(0);
    let skipping = state.skippingLine;
    while (pos < size) {
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, size - pos));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, pos);
      if (bytesRead === 0) break;
      pos += bytesRead;
      const sub = chunk.subarray(0, bytesRead);
      let idx = 0;
      if (skipping) {
        const nl = sub.indexOf(10, idx);
        if (nl === -1) continue;
        skipping = false;
        idx = nl + 1;
      }
      while (idx < sub.length) {
        const nl = sub.indexOf(10, idx);
        if (nl === -1) {
          const rest = sub.subarray(idx);
          if (carry.length + rest.length > MAX_JSONL_LINE_BYTES) {
            carry = Buffer.alloc(0);
            skipping = true;
            health.oversizedLines++;
          } else {
            carry = carry.length > 0 ? Buffer.concat([carry, rest]) : Buffer.from(rest);
          }
          break;
        }
        const slice = sub.subarray(idx, nl);
        if (carry.length + slice.length <= MAX_JSONL_LINE_BYTES) {
          visit(carry.length > 0 ? Buffer.concat([carry, slice]) : slice);
        } else {
          health.oversizedLines++;
        }
        carry = Buffer.alloc(0);
        idx = nl + 1;
      }
    }
    // A last line with no newline may still be being written: take it only once it is whole JSON.
    if (!skipping && carry.length > 0 && isWholeJson(carry)) {
      visit(carry);
      carry = Buffer.alloc(0);
    }
    state.skippingLine = skipping;
    state.offset = skipping ? pos : pos - carry.length;
  } finally {
    await handle.close();
  }
}

async function listJsonl(dir: string): Promise<string[] | null> {
  const found: string[] = [];
  const walk = async (current: string, depth: number): Promise<boolean> => {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_LOG_DIR_DEPTH) await walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        found.push(full);
      }
    }
    return true;
  };
  const ok = await walk(dir, 0);
  return ok ? found.sort() : null;
}

/** A small text file beside the logs, or null when it is missing, too large or not a plain file. */
async function readSmallFile(path: string): Promise<string | null> {
  try {
    const handle = await open(path, OPEN_NOFOLLOW_FLAGS);
    try {
      const info = await handle.stat();
      return info.isFile() && info.size <= MAX_TITLE_FILE_BYTES ? await handle.readFile("utf8") : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

async function isRegularDir(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    return info.isDirectory() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

async function isRegularFile(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Lists Antigravity transcripts directly under <brain>/<conversation-id>/ without walking browser_sandbox, scratch, or symlinks. */
async function listAntigravityTranscripts(dir: string): Promise<string[] | null> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory() || entry.name.startsWith(".")) continue;
    const convDir = join(dir, entry.name);
    const sysDir = join(convDir, ".system_generated");
    const logsDir = join(sysDir, "logs");
    const nested = join(logsDir, "transcript.jsonl");
    if ((await isRegularDir(sysDir)) && (await isRegularDir(logsDir)) && (await isRegularFile(nested))) {
      found.push(nested);
      continue;
    }
    const direct = join(convDir, "transcript.jsonl");
    if (await isRegularFile(direct)) {
      found.push(direct);
    }
  }
  return found.sort();
}

export interface UsageLog {
  /** Every event in the last LOOKBACK_MS, oldest first. */
  events: UsageEvent[];
  /** The latest limits Codex logged. */
  codexLimits: CodexLimitSnapshot | null;
  /** Whether each tool's log folder exists. */
  found: Record<Tool, boolean>;
  /** The log folders that exist. */
  dirs: Record<Tool, string[]>;
  /** Log files read for each tool: those changed in the last LOOKBACK_MS. */
  files: Record<Tool, number>;
  sources: LogSources;
  /** Lightweight structural records for tool payload bloat, file reads, and media attachments (no raw text). */
  payloads?: PayloadRecords;
  /** Lightweight per-session Claude Code schema, tools-used, and attachment stats. */
  claudeSchemas?: ClaudeSessionShapeRecord[];
  /** What couldn't be read or understood, per file. */
  parseHealth?: {
    fileStates: { tool: Tool; health: FileParseHealthState }[];
    unreadableFiles: Record<Tool, number>;
  };
}

/**
 * Reads the tools' logs, keeping what it has read: each later read parses only what was added since, so the dashboard
 * can ask again every few seconds.
 */
export class UsageReader {
  readonly sources: LogSources;
  private readonly states = new Map<string, FileState>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(sources: LogSources = defaultSources()) {
    this.sources = sources;
  }

  /** One read at a time: a read asked for during another waits for it, then picks up what changed. */
  read(now: number = Date.now()): Promise<UsageLog> {
    const run = this.queue.then(() => this.readNow(now));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * What each of these sessions was about, for those that say. Most of it was picked up while reading the logs; only
   * the names agents keep in small files of their own are read here, so ask for the few sessions being shown.
   */
  async titles(sessions: readonly { tool: Tool; session: string }[]): Promise<(string | null)[]> {
    let codexNames: Promise<Map<string, string>> | null = null;
    return Promise.all(
      sessions.map(async ({ tool, session }) => {
        // A resumed session is in more than one file: the one written last has its latest name.
        let logged: TitleRecord | undefined;
        let from = -Infinity;
        let path: string | null = null;
        let parent: string | null = null;
        for (const [p, state] of this.states) {
          if (state.tool !== tool) continue;
          if (state.childSessions.has(session)) parent = p;
          const rec = state.titles.get(session);
          if (rec) {
            logged = state.mtimeMs >= from ? { ...logged, ...rec } : { ...rec, ...logged };
            from = Math.max(from, state.mtimeMs);
          }
          if (state.session === session || (state.isSubagent && session.endsWith(`:${state.session}`))) path = p;
        }
        let named: string | null = null;
        if (tool === "codex") {
          codexNames ??= this.codexNames();
          named = (await codexNames).get(session) ?? null;
        } else if (tool === "antigravity") {
          named = await this.antigravityName(session, path, parent);
        } else if (path?.includes(`${sep}subagents${sep}`)) {
          // A subagent's task in a few words, from the call that launched it.
          named = cleanTitle(parseJson((await readSmallFile(path.replace(/\.jsonl$/, ".meta.json"))) ?? "")?.["description"]);
        }
        return named ?? pickTitle(logged);
      }),
    );
  }

  /** The log files a session is in, the one written last at the end. Empty for a session no log holds. */
  logPaths(tool: Tool, session: string): string[] {
    const own = (s: FileState): boolean =>
      s.session === session || (s.isSubagent ? tool === "claude" && session.endsWith(`:${s.session}`) : s.claudeSessions.has(session) || s.titles.has(session));
    return [...this.states]
      .filter(([, s]) => s.tool === tool && own(s))
      .sort(([, a], [, b]) => a.mtimeMs - b.mtimeMs)
      .map(([path]) => path);
  }

  private async codexNames(): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    for (const home of new Set(this.sources.codex.map((dir) => dirname(dir)))) {
      for (const [id, name] of parseCodexIndex((await readSmallFile(join(home, "session_index.jsonl"))) ?? "")) names.set(id, name);
    }
    return names;
  }

  private async antigravityName(session: string, path: string | null, parent: string | null): Promise<string | null> {
    const brain = (this.sources.antigravity ?? []).find((dir) => path?.startsWith(dir + sep));
    if (!brain) return null;
    const note = await readSmallFile(join(dirname(brain), "annotations", `${session}.pbtxt`));
    const title = note === null ? null : parseAnnotationTitle(note);
    if (title || !parent) return title;
    // A conversation another one started has no title of its own, but its parent logs the role it gave it.
    const child = parseJson((await readSmallFile(join(dirname(dirname(parent)), "subagents", `${session}.json`))) ?? "");
    return cleanTitle(obj(child?.["subagentDescriptor"])?.["role"]);
  }

  private async readNow(now: number): Promise<UsageLog> {
    const since = now - LOOKBACK_MS;
    const found: Record<Tool, boolean> = { claude: false, codex: false, antigravity: false };
    const dirs: Record<Tool, string[]> = { claude: [], codex: [], antigravity: [] };
    const files: Record<Tool, number> = { claude: 0, codex: 0, antigravity: 0 };
    const unreadableFiles: Record<Tool, number> = { claude: 0, codex: 0, antigravity: 0 };
    const seen = new Set<string>();
    for (const tool of TOOLS) {
      for (const dir of this.sources[tool] ?? []) {
        const paths = tool === "antigravity" ? await listAntigravityTranscripts(dir) : await listJsonl(dir);
        if (paths === null) continue;
        found[tool] = true;
        dirs[tool].push(dir);
        for (const path of paths) {
          if (seen.has(path)) continue;
          let info;
          try {
            info = await lstat(path);
          } catch {
            continue;
          }
          if (!info.isFile() || info.isSymbolicLink()) continue;
          if (info.mtimeMs < since) continue; // Nothing in it is recent enough to show.
          seen.add(path);
          files[tool]++;
          let state = this.states.get(path);
          if (state && state.size === info.size && state.mtimeMs === info.mtimeMs) continue;
          if (!state || info.size < state.offset) {
            // New, or rewritten rather than added to: read it from the start.
            state = newState(tool, path);
            this.states.set(path, state);
          }
          try {
            await readAppended(path, state, info.size);
            state.size = info.size;
            state.mtimeMs = info.mtimeMs;
          } catch {
            // Unreadable for now (moved, or no permission): try again next time from where it got to.
            unreadableFiles[tool]++;
          }
        }
      }
    }
    for (const path of this.states.keys()) if (!seen.has(path)) this.states.delete(path);

    // Resolve Antigravity inferred workspaces and parent→child subagent relationships.
    const agProject = new Map<string, string | null>();
    const agParent = new Map<string, string>();
    for (const state of this.states.values()) {
      if (state.tool !== "antigravity") continue;
      const proj = state.cwd ?? inferProjectFromHints(state.pathHints);
      agProject.set(state.session, proj);
      for (const child of state.childSessions) agParent.set(child, state.session);
    }

    // A resumed Claude Code session copies earlier replies into its new file: the message id still counts each once.
    const replies = new Map<string, UsageEvent>();
    const claudeUses = new Map<string, ClaudeToolUseMeta>();
    const claudeResults = new Map<string, ClaudeToolResultMeta>();
    const events: UsageEvent[] = [];
    const outputs: ToolOutputRecord[] = [];
    const fileAccesses: FileAccessRecord[] = [];
    const mediaAttachments: MediaAttachmentRecord[] = [];
    let codexLimits: CodexLimitSnapshot | null = null;
    for (const state of this.states.values()) {
      if (state.tool === "claude") {
        for (const [key, e] of state.replies) {
          const existing = replies.get(key);
          replies.set(key, {
            ...e,
            ...(existing?.shapeHash && !e.shapeHash ? { shapeHash: existing.shapeHash } : {}),
            ...(existing?.errorTools && !e.errorTools ? { errorTools: existing.errorTools } : {}),
          });
        }
        for (const [key, u] of state.claudeToolUses) claudeUses.set(key, u);
        for (const [key, r] of state.claudeToolResults) claudeResults.set(key, r);
        continue;
      }
      if (state.tool === "antigravity") {
        const parent = agParent.get(state.session) ?? null;
        const proj = agProject.get(state.session) ?? (parent ? (agProject.get(parent) ?? null) : null);
        for (const e of state.replies.values()) {
          events.push({
            ...e,
            project: proj,
            ...(parent ? { isSubagent: true, parentSession: parent } : {}),
          });
        }
        for (const o of state.agOutputs.values()) {
          if (o.ts < since) continue;
          const rest = { ...o };
          delete rest.fileOpKey;
          outputs.push({ ...rest, project: proj });
        }
        for (const f of state.agFileOps.values()) {
          if (f.ts < since) continue;
          fileAccesses.push({ ...f, project: proj });
        }
        for (const m of state.agMediaExtras.values()) {
          if (m.ts < since) continue;
          mediaAttachments.push({ tool: "antigravity", session: state.session, ts: m.ts, count: m.count });
        }
        continue;
      }
      // A call that repeats what a logged item already says is left out, so nothing is counted twice.
      const fileOps = state.codexFileOps.filter((f) => f.via === "item" || !state.codexItemClasses.has(f.cls));
      const touchesByTurn = new Map<string, FileTouch[]>();
      for (const f of fileOps) {
        if (f.turn.key !== null) {
          const list = touchesByTurn.get(f.turn.key) ?? [];
          list.push({ path: f.op.path, op: f.op.kind === "read" ? "read" : "write" });
          touchesByTurn.set(f.turn.key, list);
        }
        if (f.ts < since) continue;
        fileAccesses.push({
          tool: "codex",
          session: state.session,
          project: f.cwd,
          ts: f.ts,
          kind: f.op.kind,
          toolName: f.toolName,
          path: f.op.path,
          rangeKey: f.op.rangeKey,
          isWholeFile: f.op.isWholeFile,
          isMedia: f.op.isMedia,
          ...(f.bytes !== undefined ? { bytes: f.bytes } : {}),
        });
      }
      for (const o of state.codexOutputs) {
        if (o.ts < since) continue;
        outputs.push({
          tool: "codex",
          session: state.session,
          project: o.cwd,
          ts: o.ts,
          ...(o.turn.key !== null ? { turnKey: o.turn.key } : {}),
          toolName: o.toolName,
          bytes: o.bytes,
          ...(o.mediaCount > 0 ? { mediaCount: o.mediaCount } : {}),
          ...(o.truncatedBytes > 0 ? { truncated: true, truncatedBytes: o.truncatedBytes } : {}),
        });
      }
      for (const e of state.responses.size > 0 ? state.responses.values() : state.counted) {
        const fileTouches = e.turnKey !== undefined ? touchesByTurn.get(e.turnKey) : undefined;
        events.push(fileTouches ? { ...e, fileTouches } : e);
      }
      if (state.limits && (!codexLimits || state.limits.ts > codexLimits.ts)) codexLimits = state.limits;
    }
    const claudeReadBytes = new Map<string, number>();
    for (const r of claudeResults.values()) {
      const use = r.toolUseId ? claudeUses.get(r.toolUseId) : undefined;
      if (r.toolUseId && use?.fileOp?.kind === "read") {
        claudeReadBytes.set(r.toolUseId, (claudeReadBytes.get(r.toolUseId) ?? 0) + r.bytes);
      }
      if (r.ts >= since) {
        outputs.push({
          tool: "claude",
          session: use?.session ?? r.session,
          project: use?.cwd ?? r.cwd,
          ts: r.ts,
          ...(use?.turnKey ? { turnKey: use.turnKey } : {}),
          toolName: use?.toolName ?? "unknown",
          bytes: r.bytes,
          ...(r.mediaCount > 0 ? { mediaCount: r.mediaCount } : {}),
          ...(use?.fileOp?.kind === "read" ? { filePath: use.fileOp.path } : {}),
        });
      }
    }
    for (const [useId, u] of claudeUses) {
      if (!u.fileOp || u.ts < since) continue;
      const bytes = u.fileOp.kind === "read" ? claudeReadBytes.get(useId) : undefined;
      fileAccesses.push({
        tool: "claude",
        session: u.session,
        project: u.cwd,
        ts: u.ts,
        kind: u.fileOp.kind,
        toolName: u.toolName,
        path: u.fileOp.path,
        rangeKey: u.fileOp.rangeKey,
        isWholeFile: u.fileOp.isWholeFile,
        isMedia: u.fileOp.isMedia,
        ...(bytes !== undefined ? { bytes } : {}),
      });
    }
    events.push(...replies.values());
    events.sort((a, b) => a.ts - b.ts);
    outputs.sort((a, b) => a.ts - b.ts);
    fileAccesses.sort((a, b) => a.ts - b.ts);
    mediaAttachments.sort((a, b) => a.ts - b.ts);

    const claudeAllEventSessions = new Set<string>();
    const claudeEventSessions = new Set<string>();
    for (const e of replies.values()) {
      claudeAllEventSessions.add(e.session);
      if (e.ts >= since) claudeEventSessions.add(e.session);
    }

    const mergedClaude = new Map<
      string,
      {
        hasShape: boolean;
        firstTs: number | null;
        lastTs: number | null;
        declaredTools: Map<string, number>;
        systemBytes: number;
        toolsUsed: Map<string, number>;
        attachments: { ts: number | null; bytes: number }[];
        seenAttachmentUuids: Set<string>;
      }
    >();
    for (const state of this.states.values()) {
      if (state.tool !== "claude") continue;
      for (const [session, src] of state.claudeSessions) {
        let dst = mergedClaude.get(session);
        if (!dst) {
          dst = {
            hasShape: false,
            firstTs: null,
            lastTs: null,
            declaredTools: new Map(),
            systemBytes: 0,
            toolsUsed: new Map(),
            attachments: [],
            seenAttachmentUuids: new Set(),
          };
          mergedClaude.set(session, dst);
        }
        if (src.hasShape) dst.hasShape = true;
        if (src.firstTs !== null) dst.firstTs = dst.firstTs === null ? src.firstTs : Math.min(dst.firstTs, src.firstTs);
        if (src.lastTs !== null) dst.lastTs = dst.lastTs === null ? src.lastTs : Math.max(dst.lastTs, src.lastTs);
        if (src.systemBytes > dst.systemBytes) dst.systemBytes = src.systemBytes;
        for (const [name, bytes] of src.declaredTools) {
          if (bytes > (dst.declaredTools.get(name) ?? 0)) dst.declaredTools.set(name, bytes);
        }
        for (const [name, count] of src.toolsUsed) {
          if (count > (dst.toolsUsed.get(name) ?? 0)) dst.toolsUsed.set(name, count);
        }
        for (const att of src.attachments) {
          if (att.ts !== null && att.ts < since) continue;
          if (att.uuid) {
            if (dst.seenAttachmentUuids.has(att.uuid)) continue;
            dst.seenAttachmentUuids.add(att.uuid);
          }
          dst.attachments.push({ ts: att.ts, bytes: att.bytes });
        }
      }
    }

    const claudeSchemas: ClaudeSessionShapeRecord[] = [];
    for (const [session, rec] of mergedClaude) {
      const hasReplyEvents = claudeAllEventSessions.has(session);
      const activeInSince =
        claudeEventSessions.has(session) ||
        rec.attachments.length > 0 ||
        (rec.lastTs !== null ? rec.lastTs >= since : !hasReplyEvents && rec.hasShape);
      if (!activeInSince) continue;
      if (!rec.hasShape && rec.attachments.length === 0 && rec.toolsUsed.size === 0) continue;
      claudeSchemas.push({
        session,
        hasShape: rec.hasShape,
        firstTs: rec.firstTs,
        lastTs: rec.lastTs,
        declaredTools: mapToRecord(rec.declaredTools),
        systemBytes: rec.systemBytes,
        toolsUsed: mapToRecord(rec.toolsUsed),
        attachments: rec.attachments,
      });
    }
    return {
      events: events.filter((e) => e.ts >= since),
      codexLimits,
      found,
      dirs,
      files,
      sources: this.sources,
      payloads: {
        outputs,
        fileAccesses,
        ...(mediaAttachments.length > 0 ? { mediaAttachments } : {}),
      },
      ...(claudeSchemas.length > 0 ? { claudeSchemas } : {}),
      parseHealth: {
        fileStates: [...this.states.values()].map((state) => ({ tool: state.tool, health: state.health })),
        unreadableFiles,
      },
    };
  }
}

// ---- plans -----------------------------------------------------------------------------------------------------------

export interface Plan {
  name: string;
  /** What it costs a month at list price; null when unknown (team and enterprise plans, or a plan name not listed). */
  monthlyUsd: number | null;
  /** Read from the tool's own files, or set with --claude-plan-usd / --codex-plan-usd / --antigravity-plan-usd. */
  source: "detected" | "set";
}

/** The plan named in Claude Code's account details (`oauthAccount` in ~/.claude.json). Only the plan fields are read. */
export function claudePlanFrom(account: unknown): Plan | null {
  const a = obj(account);
  if (!a) return null;
  const type = str(a["organizationType"]) ?? "";
  const tier = `${str(a["userRateLimitTier"]) ?? ""} ${str(a["organizationRateLimitTier"]) ?? ""}`;
  const plan = (name: string, monthlyUsd: number | null): Plan => ({ name, monthlyUsd, source: "detected" });
  if (/max/i.test(type) || /max/i.test(tier)) {
    if (/20x/i.test(tier)) return plan("Max 20x", 200);
    if (/5x/i.test(tier)) return plan("Max 5x", 100);
    return plan("Max", null);
  }
  if (/pro/i.test(type)) return plan("Pro", 20);
  if (/team/i.test(type)) return plan("Team", null);
  if (/enterprise/i.test(type)) return plan("Enterprise", null);
  return null;
}

/** The plan Codex reports with its limits (`plan_type`). */
export function codexPlanFrom(planType: string | null): Plan | null {
  if (!planType) return null;
  const plan = (name: string, monthlyUsd: number | null): Plan => ({ name, monthlyUsd, source: "detected" });
  switch (planType.toLowerCase()) {
    case "free":
      return plan("Free", 0);
    case "plus":
      return plan("Plus", 20);
    case "pro":
      return plan("Pro", 200);
    default:
      return plan(planType.charAt(0).toUpperCase() + planType.slice(1), null);
  }
}

export async function detectClaudePlan(paths: readonly string[]): Promise<Plan | null> {
  for (const path of paths) {
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_CLAUDE_CONFIG_BYTES) continue;
      const handle = await open(path, OPEN_NOFOLLOW_FLAGS);
      let raw: string;
      try {
        const fdInfo = await handle.stat();
        if (!fdInfo.isFile() || fdInfo.size > MAX_CLAUDE_CONFIG_BYTES) continue;
        raw = await handle.readFile({ encoding: "utf8" });
      } finally {
        await handle.close();
      }
      const plan = claudePlanFrom(obj(JSON.parse(raw))?.["oauthAccount"]);
      if (plan) return plan;
    } catch {
      // Missing or unreadable: try the next place.
    }
  }
  return null;
}

/** A plan price set by hand. It doesn't take the detected plan's name: a price set by hand usually means another plan. */
export function setPlan(monthlyUsd: number): Plan {
  return { name: "Your plan", monthlyUsd, source: "set" };
}

// ---- summarizing -----------------------------------------------------------------------------------------------------

export interface UsageTotals {
  /** Replies (Claude Code), responses (Codex), or turns (Antigravity). */
  events: number;
  sessions: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  valueUsd: number;
  /** Events whose model isn't in the price table: counted in tokens, not in value. */
  unpricedEvents: number;
}

export interface WindowStatus {
  label: string;
  /** Reported by the tool (Codex), or estimated from the log (Claude Code). */
  kind: "reported" | "estimated";
  /** False when no window is open: the last one ended and nothing has run since. */
  open: boolean;
  start: number | null;
  resetsAt: number | null;
  /** Percent of the limit used, as reported. Null when estimated. */
  usedPercent: number | null;
  /** When the reading was taken: the tool's log line, or now for an estimate. */
  asOf: number;
  /** How much of the window had gone by then. */
  elapsedPercent: number | null;
  /** Where the percent used would be at reset if use went on at the pace so far. */
  projectedPercent: number | null;
  /** When that pace reaches the limit, if before the reset. */
  limitAt: number | null;
  /** API value of the work done in the window so far. */
  valueUsd: number;
  /** Reported windows: the whole limit's API value, worked out from the value so far and the percent used. */
  fullValueUsd: number | null;
  /** Estimated windows: the biggest finished window in the log, to compare with. */
  peakValueUsd: number | null;
  burnUsdPerHour: number | null;
  /** Tokens read or written in the window so far. */
  tokens: number;
  /** Estimated windows: the most tokens any finished window in the log used. */
  peakTokens: number | null;
}

export interface ToolReport {
  tool: Tool;
  name: string;
  found: boolean;
  /** The log folders read, with the home folder shown as ~; when none was found, the folders looked in. */
  dirs: string[];
  files: number;
  /** Over the range shown. */
  totals: UsageTotals;
  plan: Plan | null;
  /** API value over the last 30 days (today and the 29 days before), whatever the range. */
  last30Usd: number;
  /** last30Usd over the plan's monthly price. */
  multiple: number | null;
  /** The first event in the log, when it is less than 30 days old: last30Usd then covers less than 30 days. */
  since: number | null;
  windows: WindowStatus[];
  /** The latest event at all. */
  lastTs: number | null;
}

export interface UsageBucket {
  start: number;
  claudeUsd: number;
  codexUsd: number;
  antigravityUsd: number;
  claudeTokens: number;
  codexTokens: number;
  antigravityTokens: number;
}

/** One agent's part of a slice of the activity timeline. */
export interface ActivitySlice {
  events: number;
  valueUsd: number;
  /** Every token read or written. */
  tokens: number;
  /** Cache breaks plus whole turns spent on failed calls, each dollar once. Sums to the two reports' total less their overlap. */
  wasteUsd: number;
  /** The same waste in tokens: tokens re-sent after a break, and the full-price tokens (no cache reads) on a failed-call turn. */
  wasteTokens: number;
  breaks: number;
  errorTurns: number;
  cachedTokens: number;
  promptTokens: number;
}

export interface ActivityBucket {
  start: number;
  tools: Partial<Record<Tool, ActivitySlice>>;
}

export interface UsageData {
  mode: "subscriptions";
  generatedAt: number;
  range: { key: RangeKey; label: string; unit: TimelineUnit; from: number; to: number };
  tools: ToolReport[];
  /** `activity` is the same span in finer slices: an hour over 24h, six hours over 7 days, a day beyond that. */
  timeline: { unit: TimelineUnit; buckets: UsageBucket[]; activity: ActivityBucket[] };
  byProject: { tool: Tool; project: string; sessions: number; events: number; tokens: number; valueUsd: number; lastTs: number }[];
  byModel: { tool: Tool; model: string; events: number; tokens: number; valueUsd: number; priced: boolean }[];
  /** Findings, the weekly rhythm, Claude Code's windows, sessions and context efficiency, over the range. */
  insights: Insights;
  /** What in the logs couldn't be read, recognized, or priced. Absent when the log wasn't checked. */
  parseHealth?: ParseHealthSummary;
}

/** Shows a path under the home folder as ~/…. Works with both POSIX and Windows separators. */
export function shortPath(path: string, home: string = homedir()): string {
  if (path === home) return "~";
  if (path.startsWith(home + sep)) return `~${path.slice(home.length)}`;
  const pSlash = path.replace(/\\/g, "/");
  const hSlash = home.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!hSlash) return path;
  if (pSlash === hSlash) return "~";
  if (pSlash.startsWith(`${hSlash}/`)) return `~${pSlash.slice(hSlash.length)}`;
  if (WINDOWS_ABS_RE.test(pSlash) && WINDOWS_ABS_RE.test(hSlash)) {
    const pLower = pSlash.toLowerCase();
    const hLower = hSlash.toLowerCase();
    if (pLower === hLower) return "~";
    if (pLower.startsWith(`${hLower}/`)) return `~${pSlash.slice(hSlash.length)}`;
  }
  return path;
}

function totalsOf(events: readonly UsageEvent[]): UsageTotals {
  const t: UsageTotals = { events: events.length, sessions: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, valueUsd: 0, unpricedEvents: 0 };
  const sessions = new Set<string>();
  for (const e of events) {
    sessions.add(e.session);
    t.input += e.usage.input;
    t.output += e.usage.output;
    t.cacheRead += e.usage.cacheRead;
    t.cacheWrite += e.usage.cacheWrite5m + e.usage.cacheWrite1h;
    if (e.valueUsd === null) t.unpricedEvents++;
    else t.valueUsd += e.valueUsd;
  }
  t.sessions = sessions.size;
  return t;
}

const valueOf = (events: readonly UsageEvent[]): number => events.reduce((sum, e) => sum + (e.valueUsd ?? 0), 0);

function windowLabel(minutes: number): string {
  if (minutes === 300) return "5-hour limit";
  if (minutes === 10_080) return "Weekly limit";
  if (minutes % 1440 === 0) return `${minutes / 1440}-day limit`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour limit`;
  return `${minutes}-minute limit`;
}

/** Codex's limits as last logged, with the pace so far. A window that has reset since shows as 0% used. */
function codexWindows(snap: CodexLimitSnapshot | null, events: readonly UsageEvent[], now: number): WindowStatus[] {
  if (!snap) return [];
  const out: WindowStatus[] = [];
  for (const r of [snap.primary, snap.secondary]) {
    if (!r) continue;
    const windowMs = r.windowMinutes * MINUTE;
    const start = r.resetsAt - windowMs;
    const label = windowLabel(r.windowMinutes);
    if (now >= r.resetsAt) {
      // It reset after Codex last logged, and nothing has run since.
      out.push({ label, kind: "reported", open: false, start: null, resetsAt: null, usedPercent: 0, asOf: snap.ts, elapsedPercent: null, projectedPercent: null, limitAt: null, valueUsd: 0, fullValueUsd: null, peakValueUsd: null, burnUsdPerHour: null, tokens: 0, peakTokens: null });
      continue;
    }
    const used = Math.max(0, r.usedPercent);
    const gone = Math.min(1, Math.max(0, (snap.ts - start) / windowMs));
    // Too early in a window to say anything about pace.
    const projected = gone >= 0.02 ? used / gone : null;
    const limitAt = used >= 100 ? snap.ts : projected !== null && projected > 100 && used > 0 ? snap.ts + ((100 - used) / used) * (snap.ts - start) : null;
    const inWindow = events.filter((e) => e.ts >= start && e.ts <= snap.ts);
    const valueUsd = valueOf(inWindow);
    out.push({
      label,
      kind: "reported",
      open: true,
      start,
      resetsAt: r.resetsAt,
      usedPercent: used,
      asOf: snap.ts,
      elapsedPercent: gone * 100,
      projectedPercent: projected,
      limitAt,
      valueUsd,
      // Below a few percent the percent is too coarse to scale up.
      fullValueUsd: used >= 5 && valueUsd > 0 ? valueUsd / (used / 100) : null,
      peakValueUsd: null,
      burnUsdPerHour: null,
      tokens: inWindow.reduce((sum, e) => sum + tokensOf(e.usage), 0),
      peakTokens: null,
    });
  }
  return out;
}

/**
 * Claude Code's 5-hour window, estimated: a window opens at the start of the hour of the first reply after the last one
 * closed, and lasts five hours. Its value so far is compared with the biggest finished window in the log.
 */
function claudeWindows(events: readonly UsageEvent[], now: number): WindowStatus[] {
  const blocks = fiveHourBlocks(events).map((b) => ({ start: b.start, first: b.first, value: b.valueUsd, tokens: b.tokens }));
  const last = blocks[blocks.length - 1];
  const active = last && now < last.start + FIVE_HOURS ? last : null;
  const finished = active ? blocks.slice(0, -1) : blocks;
  const peak = finished.length > 0 ? Math.max(...finished.map((b) => b.value)) : null;
  const peakTokens = finished.length > 0 ? Math.max(...finished.map((b) => b.tokens)) : null;
  if (!active) {
    return [{ label: "5-hour window", kind: "estimated", open: false, start: null, resetsAt: null, usedPercent: null, asOf: now, elapsedPercent: null, projectedPercent: null, limitAt: null, valueUsd: 0, fullValueUsd: null, peakValueUsd: peak, burnUsdPerHour: null, tokens: 0, peakTokens }];
  }
  const resetsAt = active.start + FIVE_HOURS;
  // The pace since the first reply, over at least a quarter hour so one reply doesn't read as a huge rate.
  const hours = Math.max(0.25, (now - active.first) / HOUR);
  return [{
    label: "5-hour window",
    kind: "estimated",
    open: true,
    start: active.start,
    resetsAt,
    usedPercent: null,
    asOf: now,
    elapsedPercent: Math.min(100, ((now - active.start) / FIVE_HOURS) * 100),
    projectedPercent: null,
    limitAt: null,
    valueUsd: active.value,
    fullValueUsd: null,
    peakValueUsd: peak,
    burnUsdPerHour: active.value / hours,
    tokens: active.tokens,
    peakTokens,
  }];
}

function nextBucket(start: number, unit: TimelineUnit): number {
  if (unit === "hour") return start + HOUR;
  const d = new Date(start);
  d.setDate(d.getDate() + (unit === "week" ? 7 : 1));
  return d.getTime();
}

export interface SummaryOptions {
  now?: Date;
  range?: RangeKey;
  /** Each tool's plan. Codex's is read from its log when not given. */
  plans?: Partial<Record<Tool, Plan | null>>;
  home?: string;
  /** Keep each agent's own top sessions, so the page can be filtered to one. */
  sessionsPerAgent?: boolean;
}

export function summarizeUsage(log: UsageLog, options: SummaryOptions = {}): UsageData {
  const now = options.now ?? new Date();
  const to = now.getTime();
  const key = options.range ?? DEFAULT_RANGE;
  const { label, unit } = RANGES[key];
  const from = rangeStart(key, now);
  const home = options.home ?? homedir();
  const all = log.events.filter((e) => e.ts <= to);
  const inRange = all.filter((e) => e.ts >= from);

  const tools = TOOLS.map((tool): ToolReport => {
    const mine = all.filter((e) => e.tool === tool);
    // The same 30 days as the dashboard's 30-day range, so the two agree.
    const last30From = rangeStart("30d", now);
    const last30Usd = valueOf(mine.filter((e) => e.ts >= last30From));
    const given = options.plans?.[tool];
    const plan = given !== undefined ? given : tool === "codex" ? codexPlanFrom(log.codexLimits?.plan ?? null) : null;
    const first = mine[0]?.ts ?? null;
    const found = Boolean(log.found[tool]);
    const toolDirs = found ? (log.dirs[tool] ?? []) : (log.sources[tool] ?? []);
    return {
      tool,
      name: TOOL_NAMES[tool],
      found,
      dirs: toolDirs.map((d) => shortPath(d, home)),
      files: log.files[tool] ?? 0,
      totals: totalsOf(inRange.filter((e) => e.tool === tool)),
      plan,
      last30Usd,
      // Work that couldn't be priced isn't worth nothing, so it gives no multiple.
      multiple: plan?.monthlyUsd && !(last30Usd === 0 && mine.some((e) => e.ts >= last30From && e.valueUsd === null)) ? last30Usd / plan.monthlyUsd : null,
      since: first !== null && first > last30From ? first : null,
      windows: tool === "codex" ? codexWindows(log.codexLimits, mine, to) : tool === "claude" ? claudeWindows(mine, to) : [],
      lastTs: mine[mine.length - 1]?.ts ?? null,
    };
  });

  const buckets: UsageBucket[] = [];
  for (let start = from; start <= to && buckets.length < 500; start = nextBucket(start, unit)) {
    buckets.push({ start, claudeUsd: 0, codexUsd: 0, antigravityUsd: 0, claudeTokens: 0, codexTokens: 0, antigravityTokens: 0 });
  }
  let b = 0;
  for (const e of inRange) {
    while (b + 1 < buckets.length && buckets[b + 1]!.start <= e.ts) b++;
    const bucket = buckets[b];
    if (!bucket) break;
    if (e.tool === "claude") {
      bucket.claudeUsd += e.valueUsd ?? 0;
      bucket.claudeTokens += tokensOf(e.usage);
    } else if (e.tool === "codex") {
      bucket.codexUsd += e.valueUsd ?? 0;
      bucket.codexTokens += tokensOf(e.usage);
    } else {
      bucket.antigravityUsd += e.valueUsd ?? 0;
      bucket.antigravityTokens += tokensOf(e.usage);
    }
  }

  const projects = new Map<string, UsageData["byProject"][number] & { ids: Set<string> }>();
  const models = new Map<string, UsageData["byModel"][number]>();
  for (const e of inRange) {
    const project = e.project === null ? "(unknown folder)" : shortPath(e.project, home);
    const pk = `${e.tool}\0${project}`;
    const p = projects.get(pk) ?? { tool: e.tool, project, sessions: 0, events: 0, tokens: 0, valueUsd: 0, lastTs: 0, ids: new Set<string>() };
    p.ids.add(e.session);
    p.events++;
    p.tokens += tokensOf(e.usage);
    p.valueUsd += e.valueUsd ?? 0;
    p.lastTs = Math.max(p.lastTs, e.ts);
    projects.set(pk, p);
    const model = e.model ?? "(unknown model)";
    const mk = `${e.tool}\0${model}`;
    const m = models.get(mk) ?? { tool: e.tool, model, events: 0, tokens: 0, valueUsd: 0, priced: e.valueUsd !== null };
    m.events++;
    m.tokens += tokensOf(e.usage);
    m.valueUsd += e.valueUsd ?? 0;
    models.set(mk, m);
  }
  const byValue = (a: { valueUsd: number; tokens: number }, b: { valueUsd: number; tokens: number }): number => b.valueUsd - a.valueUsd || b.tokens - a.tokens;

  const payloadsInRange: PayloadRecords | undefined = log.payloads
    ? {
        outputs: log.payloads.outputs.filter((o) => o.ts >= from && o.ts <= to),
        fileAccesses: log.payloads.fileAccesses.filter((f) => f.ts >= from && f.ts <= to),
        ...(log.payloads.mediaAttachments
          ? { mediaAttachments: log.payloads.mediaAttachments.filter((m) => m.ts >= from && m.ts <= to) }
          : {}),
      }
    : undefined;

  const unpriced: Record<Tool, { events: number; models: Set<string> }> = {
    claude: { events: 0, models: new Set() },
    codex: { events: 0, models: new Set() },
    antigravity: { events: 0, models: new Set() },
  };
  for (const e of inRange) {
    if (e.valueUsd !== null) continue;
    unpriced[e.tool].events++;
    if (e.model !== null) unpriced[e.tool].models.add(e.model);
  }

  const breakUsd = new Map<UsageEvent, { usd: number; tokens: number }>();
  const insights = buildInsights(inRange, tools, (p) => shortPath(p, home), {
    ...(payloadsInRange ? { payloads: payloadsInRange } : {}),
    claudeSchemas: log.claudeSchemas ?? [],
    ...(options.sessionsPerAgent ? { sessionsPerAgent: true } : {}),
    from,
    to,
    onBreak: (event, usd, tokens) => breakUsd.set(event, { usd, tokens }),
  });

  return {
    mode: "subscriptions",
    generatedAt: to,
    range: { key, label, unit, from, to },
    tools,
    timeline: { unit, buckets, activity: activityTimeline(inRange, breakUsd, from, to, key) },
    byProject: [...projects.values()].map(({ ids, ...p }) => ({ ...p, sessions: ids.size })).sort(byValue),
    byModel: [...models.values()].sort(byValue),
    insights,
    ...(log.parseHealth
      ? { parseHealth: summarizeParseHealth({ ...log.parseHealth, filesScanned: log.files, unpricedByTool: unpriced }) }
      : {}),
  };
}

/** The range in slices fine enough to scrub, each with what every agent spent, wasted and read from cache. */
function activityTimeline(events: readonly UsageEvent[], breakUsd: ReadonlyMap<UsageEvent, { usd: number; tokens: number }>, from: number, to: number, key: RangeKey): ActivityBucket[] {
  const hours = key === "24h" ? 1 : key === "7d" ? 6 : 24;
  const out: ActivityBucket[] = [];
  for (let start = from; start <= to && out.length < 500; ) {
    out.push({ start, tools: {} });
    // Local hours, so a slice still starts at midnight after the clocks change.
    const d = new Date(start);
    start = hours === 1 ? start + HOUR : d.setHours(d.getHours() + hours);
  }
  let i = 0;
  for (const e of events) {
    while (i + 1 < out.length && out[i + 1]!.start <= e.ts) i++;
    const bucket = out[i];
    if (!bucket) break;
    const slice = (bucket.tools[e.tool] ??= { events: 0, valueUsd: 0, tokens: 0, wasteUsd: 0, wasteTokens: 0, breaks: 0, errorTurns: 0, cachedTokens: 0, promptTokens: 0 });
    const usd = e.valueUsd ?? 0;
    const tokens = tokensOf(e.usage);
    const failed = Boolean(e.errorTools?.length);
    const extra = breakUsd.get(e);
    slice.events++;
    slice.valueUsd += usd;
    slice.tokens += tokens;
    slice.cachedTokens += e.usage.cacheRead;
    slice.promptTokens += e.usage.input + e.usage.cacheRead + e.usage.cacheWrite5m + e.usage.cacheWrite1h;
    if (extra !== undefined) slice.breaks++;
    if (failed) slice.errorTurns++;
    // A recovery turn is counted whole, which already holds any re-read on it.
    slice.wasteUsd += failed ? usd : (extra?.usd ?? 0);
    // A failed-call turn counts what it paid full price for, which already holds any tokens a break re-sent on it.
    slice.wasteTokens += failed ? tokens - e.usage.cacheRead : (extra?.tokens ?? 0);
  }
  return out;
}

// ---- loading, for the CLI and the dashboard --------------------------------------------------------------------------

export interface UsageOptions {
  /** A monthly plan price to use instead of the detected one. */
  claudePlanUsd?: number;
  codexPlanUsd?: number;
  antigravityPlanUsd?: number;
  sources?: LogSources;
  /**
   * What only the dashboard page shows: each agent's own top sessions, and a title on each. Titles are private text, so
   * nothing that prints or exports asks for them.
   */
  forPage?: boolean;
  /** Only this agent's logs, so that every figure, including shared files and the weekly rhythm, is its own. */
  agent?: Tool;
}

/** The part of a log one agent wrote. */
export function scopeLogToAgent(log: UsageLog, agent: Tool): UsageLog {
  const own = <T extends { tool: Tool }>(rows: readonly T[]): T[] => rows.filter((r) => r.tool === agent);
  const { payloads, claudeSchemas, parseHealth, ...rest } = log;
  return {
    ...rest,
    events: own(log.events),
    ...(payloads
      ? {
          payloads: {
            outputs: own(payloads.outputs),
            fileAccesses: own(payloads.fileAccesses),
            ...(payloads.mediaAttachments ? { mediaAttachments: own(payloads.mediaAttachments) } : {}),
          },
        }
      : {}),
    ...(claudeSchemas && agent === "claude" ? { claudeSchemas } : {}),
    ...(parseHealth ? { parseHealth: { ...parseHealth, fileStates: own(parseHealth.fileStates) } } : {}),
  };
}

/** Plan prices set in the environment: INFERENCACHE_CLAUDE_PLAN_USD, INFERENCACHE_CODEX_PLAN_USD, INFERENCACHE_ANTIGRAVITY_PLAN_USD. */
export function planPricesFromEnv(env: NodeJS.ProcessEnv = process.env): Pick<UsageOptions, "claudePlanUsd" | "codexPlanUsd" | "antigravityPlanUsd"> {
  const out: Pick<UsageOptions, "claudePlanUsd" | "codexPlanUsd" | "antigravityPlanUsd"> = {};
  const claude = parsePlanUsd(env["INFERENCACHE_CLAUDE_PLAN_USD"]);
  const codex = parsePlanUsd(env["INFERENCACHE_CODEX_PLAN_USD"]);
  const antigravity = parsePlanUsd(env["INFERENCACHE_ANTIGRAVITY_PLAN_USD"]);
  if (claude !== null) out.claudePlanUsd = claude;
  if (codex !== null) out.codexPlanUsd = codex;
  if (antigravity !== null) out.antigravityPlanUsd = antigravity;
  return out;
}

/** A monthly price in dollars, such as "200" or "$100". Null when it isn't one. */
export function parsePlanUsd(value: string | undefined): number | null {
  if (value === undefined || value.trim() === "") return null;
  const n = Number(value.trim().replace(/^\$/, ""));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

let shared: { reader: UsageReader; key: string } | null = null;
let claudePlanCache: { at: number; key: string; plan: Promise<Plan | null> } | null = null;

function sharedReader(sources: LogSources): UsageReader {
  const key = JSON.stringify(sources);
  if (!shared || shared.key !== key) shared = { reader: new UsageReader(sources), key };
  return shared.reader;
}

/** A session's log files and title. Paths come only from the logs found on disk, never from what was asked for. */
export async function findSession(tool: Tool, session: string, options: UsageOptions = {}): Promise<{ paths: string[]; title: string | null }> {
  const reader = sharedReader(options.sources ?? defaultSources());
  await reader.read();
  const paths = reader.logPaths(tool, session);
  return { paths, title: paths.length > 0 ? ((await reader.titles([{ tool, session }]))[0] ?? null) : null };
}

/** Reads the logs (only what changed since the last call) and summarizes them for a range. */
export async function loadUsage(range: RangeKey, options: UsageOptions = {}, now: Date = new Date()): Promise<UsageData> {
  const sources = options.sources ?? defaultSources();
  const key = JSON.stringify(sources);
  const reader = sharedReader(sources);
  const log = await reader.read(now.getTime());
  // The account file can be large and rarely changes: read it at most once a minute.
  if (!claudePlanCache || claudePlanCache.key !== key || now.getTime() - claudePlanCache.at > MINUTE) {
    claudePlanCache = { at: now.getTime(), key, plan: detectClaudePlan(sources.claudeConfig) };
  }
  const plans: Record<Tool, Plan | null> = {
    claude: options.claudePlanUsd !== undefined ? setPlan(options.claudePlanUsd) : await claudePlanCache.plan,
    codex: options.codexPlanUsd !== undefined ? setPlan(options.codexPlanUsd) : codexPlanFrom(log.codexLimits?.plan ?? null),
    antigravity: options.antigravityPlanUsd !== undefined ? setPlan(options.antigravityPlanUsd) : null,
  };
  const data = summarizeUsage(options.agent ? scopeLogToAgent(log, options.agent) : log, { now, range, plans, sessionsPerAgent: options.forPage === true });
  if (options.forPage) {
    const { sessions } = data.insights;
    const titles = await reader.titles(sessions);
    data.insights.sessions = sessions.map((s, i) => ({ ...s, title: titles[i] ?? null }));
  }
  return data;
}

// ---- the terminal report ---------------------------------------------------------------------------------------------

const nf = new Intl.NumberFormat("en-US");

function usd(n: number): string {
  if (n === 0) return "$0.00";
  if (Math.abs(n) < 0.01) return `$${n.toFixed(4)}`;
  if (Math.abs(n) < 1000) return `$${n.toFixed(2)}`;
  return `$${nf.format(Math.round(n))}`;
}

export function compactTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  for (const [size, suffix] of [[1e9, "B"], [1e6, "M"], [1e3, "k"]] as const) {
    if (n >= size) {
      const v = n / size;
      return `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, "")}${suffix}`;
    }
  }
  return String(n);
}

/** Whole dollars without cents: a plan price. */
const price = (n: number): string => (Number.isInteger(n) ? `$${nf.format(n)}` : usd(n));

function when(ts: number, now: number): string {
  const d = new Date(ts);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return new Date(now).toDateString() === d.toDateString() ? time : `${d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} ${time}`;
}

function windowLine(w: WindowStatus, now: number): string {
  if (w.kind === "estimated") {
    const peak = w.peakValueUsd !== null && w.peakValueUsd > 0 ? `, your biggest was ${usd(w.peakValueUsd)}` : "";
    if (!w.open) return `no window open; the next message starts one${peak}`;
    const pace = w.burnUsdPerHour !== null ? `, ${usd(w.burnUsdPerHour)}/hour` : "";
    return `${usd(w.valueUsd)} so far${pace} (estimated) · resets ${when(w.resetsAt!, now)}${peak}`;
  }
  if (!w.open) return `0% used (it reset since Codex last logged, ${when(w.asOf, now)})`;
  const parts = [`${w.usedPercent!.toFixed(0)}% used`, `resets ${when(w.resetsAt!, now)}`];
  if (w.limitAt !== null) parts.push(`on pace to hit it ${when(w.limitAt, now)}`);
  else if (w.projectedPercent !== null) parts.push(`on pace for ${Math.min(100, w.projectedPercent).toFixed(0)}% by then`);
  if (w.fullValueUsd !== null) parts.push(`the whole limit is worth about ${usd(w.fullValueUsd)}`);
  return `${parts.join(" · ")}  (as of ${when(w.asOf, now)})`;
}

const TOOL_NOUNS: Record<Tool, [string, string]> = {
  claude: ["reply", "replies"],
  codex: ["response", "responses"],
  antigravity: ["turn", "turns"],
};

export function formatUsage(data: UsageData): string {
  const now = data.generatedAt;
  const lines = [`Local coding-agent audit · ${data.range.label.toLowerCase()}, valued at API list prices (not subscription bills)`, ""];
  const healthByTool = new Map(data.insights.cacheHealth.map((c) => [c.tool, c]));
  const forensicsByTool = new Map(data.insights.cacheForensics.map((c) => [c.tool, c]));
  const subByTool = new Map(data.insights.subagents.map((s) => [s.tool, s]));
  const waitByTool = new Map(data.insights.waitTime.byTool.map((w) => [w.tool, w]));
  const errByTool = new Map(data.insights.errorClusters.byTool.map((e) => [e.tool, e]));
  const agLaunches = data.insights.subagentRouting.antigravityLaunches;
  const ccSubagents = data.insights.subagentRouting.claudeSubagents;
  const count = (n: number, singular: string, plural: string): string => `${nf.format(n)} ${n === 1 ? singular : plural}`;
  for (const t of data.tools) {
    lines.push(`${t.name}  (${t.dirs.join(", ")})`);
    if (!t.found) {
      lines.push(`  No logs found.`, "");
      continue;
    }
    const x = t.totals;
    const [one, many] = TOOL_NOUNS[t.tool];
    if (x.events === 0) {
      const last = t.lastTs !== null ? ` (last used ${when(t.lastTs, now)})` : "";
      lines.push(`  Worth          nothing in the ${data.range.label.toLowerCase()}${last}`);
    } else {
      const worth = x.unpricedEvents === x.events ? "not priced" : usd(x.valueUsd);
      lines.push(`  Worth          ${worth} across ${count(x.sessions, "session", "sessions")} and ${count(x.events, one, many)}`);
      lines.push(`  Tokens         ${compactTokens(x.input)} in · ${compactTokens(x.output)} out · ${compactTokens(x.cacheRead)} cache read · ${compactTokens(x.cacheWrite)} cache write`);
      const fresh = x.input + x.output + x.cacheWrite;
      const allTokens = fresh + x.cacheRead;
      if (allTokens > 0) {
        const share = (100 * fresh) / allTokens;
        lines.push(`  Work split     ${share.toFixed(1).replace(/\.0$/, "")}% fresh (${compactTokens(fresh)} in+out+write) · ${compactTokens(x.cacheRead)} replayed from cache`);
      }
      const ch = healthByTool.get(t.tool);
      if (ch && ch.totalReadTokens > 0) {
        const breaksNote = ch.breaks > 0 ? ` · ${count(ch.breaks, "cache break", "cache breaks")} (+${usd(ch.breakCostUsd)} re-read cost)` : "";
        lines.push(`  Prompt cache   ${Math.round(ch.hitRate * 100)}% hit rate${breaksNote}`);
        const cf = forensicsByTool.get(t.tool);
        if (cf && cf.breaks > 0) {
          const causes: string[] = [];
          if (cf.idleTtl.count > 0) causes.push(`${nf.format(cf.idleTtl.count)} ${formatIdleTtlLabel(cf)} (${usd(cf.idleTtl.costUsd)})`);
          if (cf.shapeChange.count > 0) causes.push(`${nf.format(cf.shapeChange.count)} shape change (${usd(cf.shapeChange.costUsd)})`);
          if (cf.activeMiss.count > 0) causes.push(`${nf.format(cf.activeMiss.count)} active miss (${usd(cf.activeMiss.costUsd)})`);
          const gap = cf.medianGapMs !== null && cf.p90GapMs !== null ? ` · gap median ${formatGap(cf.medianGapMs)}, p90 ${formatGap(cf.p90GapMs)}` : "";
          lines.push(`                 ${causes.join(" · ")}${gap}`);
        }
      }
      const sub = subByTool.get(t.tool);
      if (sub && sub.events > 0) {
        const spent = x.unpricedEvents === x.events ? "not priced" : `${usd(sub.valueUsd)} (${Math.round(sub.shareOfValue * 100)}%)`;
        lines.push(`  Subagents      ${spent} across ${count(sub.sessions, "session", "sessions")} and ${count(sub.events, one, many)}`);
      }
      const wt = waitByTool.get(t.tool);
      if (wt && wt.totalMs > 0) {
        const parts: string[] = [];
        if (wt.thinkingMs > 0) parts.push(`${formatDuration(wt.thinkingMs)} ${t.tool === "claude" ? "thinking" : "model wait"}`);
        if (wt.toolStreamMs > 0) parts.push(`${formatDuration(wt.toolStreamMs)} tool stream`);
        if (wt.toolExecMs > 0) parts.push(`${formatDuration(wt.toolExecMs)} tool exec`);
        const topModel = data.insights.waitTime.byModel.find((m) => m.tool === t.tool);
        if (topModel) parts.push(`top: ${modelName(topModel.model)} ${formatDuration(topModel.totalMs)}`);
        lines.push(`  Wait time      ${formatDuration(wt.totalMs)} (${parts.join(" · ")})`);
      }
      if (t.tool === "antigravity" && agLaunches.total > 0) {
        const flashTotal = agLaunches.flashCount + agLaunches.flashLiteCount;
        lines.push(`  Subagent route ${count(agLaunches.total, "launch", "launches")} · ${nf.format(agLaunches.inheritCount)} inherit (${Math.round(agLaunches.inheritShare * 100)}%) · ${nf.format(flashTotal)} flash`);
      } else if (t.tool === "claude" && ccSubagents.events > 0 && ccSubagents.byModel.length > 0) {
        const mix = ccSubagents.byModel.slice(0, 3).map((m) => `${m.label} ${Math.round(m.shareOfValue * 100)}%`).join(" · ");
        lines.push(`  Subagent mix   ${mix}`);
      }
      const err = errByTool.get(t.tool);
      if (err && err.totalErrors > 0) {
        const streakNote = err.retryStreaks > 0 ? ` · ${count(err.retryStreaks, "retry streak", "retry streaks")}` : "";
        lines.push(`  Tool errors    ${count(err.totalErrors, "error", "errors")} (${(err.errorRate * 100).toFixed(1)}% of ${many}${err.recoveryUsd > 0 ? ` · ${usd(err.recoveryUsd)} recovery` : ""}${streakNote})`);
      }
      if (x.unpricedEvents > 0) lines.push(`                 ${nf.format(x.unpricedEvents)} ${many} used a model the price table doesn't have, and count as $0`);
    }
    if (t.tool === "claude" && data.insights.schemaTax.claude) {
      const st = data.insights.schemaTax.claude;
      if (st.sessionsWithShape > 0) {
        const avgTools = st.avgDeclaredTools.toFixed(1).replace(/\.0$/, "");
        lines.push(`  Tool schemas   ${avgTools} tools/session (${Math.round(st.avgUnusedShare * 100)}% unused) · ~${compactTokens(Math.round(st.avgSchemaTokensPerTurn))} tok/turn`);
      }
      if (st.attachmentCount > 0) {
        lines.push(`  Attachments    ${nf.format(st.attachmentCount)} (${formatSchemaBytes(st.attachmentBytes)})`);
      }
    }
    if (t.tool === "antigravity" && data.insights.schemaTax.antigravity) {
      const ag = data.insights.schemaTax.antigravity;
      lines.push(`  Turn-1 context ${compactTokens(ag.medianTurn1ContextTokens)} median · ${compactTokens(ag.p90Turn1ContextTokens)} p90 · ${count(ag.mcpCalls, "MCP call", "MCP calls")}`);
    }
    const span = t.since !== null ? `since ${new Date(t.since).toLocaleDateString("en-US", { month: "short", day: "numeric" })} (the log goes back no further)` : "last 30 days";
    const worked = t.last30Usd === 0 && x.unpricedEvents > 0 ? "not priced" : usd(t.last30Usd);
    if (t.plan) {
      const cost = t.plan.monthlyUsd === null ? "price unknown" : `${price(t.plan.monthlyUsd)}/month${t.plan.source === "set" ? "" : " list price"}`;
      const multiple = t.multiple !== null ? ` = ${t.multiple.toFixed(1)}× the price` : "";
      lines.push(`  Plan           ${t.plan.name}, ${cost} · ${span}: ${worked}${multiple}`);
    } else {
      lines.push(`  Plan           unknown · ${span}: ${worked}`);
    }
    for (const w of t.windows) lines.push(`  ${w.label.padEnd(15)}${windowLine(w, now)}`);
    if (t.tool === "claude") lines.push("                 Claude Code doesn't log your plan's limits. Run /usage in Claude Code to see them.");
    const top = data.byProject.filter((p) => p.tool === t.tool).slice(0, 3);
    if (top.length > 0) lines.push(`  Top projects   ${top.map((p) => `${basename(p.project)} ${p.valueUsd === 0 && x.unpricedEvents > 0 ? "(not priced)" : usd(p.valueUsd)}`).join(" · ")}`);
    lines.push("");
  }

  if (data.insights.toolBloat.length > 0) {
    lines.push("Context growth by tool call");
    for (const b of data.insights.toolBloat.slice(0, 6)) {
      lines.push(`  ${b.name.padEnd(22)} ${compactTokens(b.addedTokens).padStart(7)} added (${compactTokens(b.avgAddedTokens)}/call · ${nf.format(b.calls)} calls · ${TOOL_NAMES[b.tool]})`);
    }
    lines.push("");
  }

  const pb = data.insights.payloadBloat;
  if (pb.totalCalls > 0 || pb.fileReads.total > 0 || pb.mediaAttachments > 0) {
    lines.push("Payload & media bloat");
    if (pb.totalCalls > 0) {
      const amp = pb.amplifiedTokens > 0 ? ` · ${compactTokens(pb.amplifiedTokens)} bounded re-read tokens` : "";
      lines.push(`  Tool outputs   ${formatBytes(pb.totalBytes)} across ${count(pb.totalCalls, "call", "calls")} · ${count(pb.jumboCount, "jumbo", "jumbos")} >= 16 KB (${formatBytes(pb.jumboBytes)})${amp}`);
    }
    if (pb.fileReads.total > 0) {
      const wf = Math.round(pb.fileReads.wholeFileShare * 100);
      const mediaNote = pb.fileReads.media.total > 0
        ? `; media: ${nf.format(pb.fileReads.media.total)} reads / ${nf.format(pb.fileReads.media.repeated)} repeats`
        : "";
      lines.push(`  File reads     ${count(pb.fileReads.total, "read", "reads")} (${wf}% whole-file · ${count(pb.fileReads.repeated, "repeat", "repeats")}${mediaNote})`);
    }
    if (pb.mediaAttachments > 0 || pb.truncatedOutputs > 0) {
      lines.push(`  Media & trunc  ${count(pb.mediaAttachments, "media image", "media images")} · ${count(pb.truncatedOutputs, "truncated output", "truncated outputs")}`);
    }
    for (const b of pb.byTool.slice(0, 4)) {
      const jumbo = b.jumboCount > 0 ? `${nf.format(b.jumboCount)} jumbo · ` : "";
      lines.push(`    ${b.toolName.padEnd(20)} ${formatBytes(b.totalBytes).padStart(8)} (${jumbo}${nf.format(b.calls)} calls · ${TOOL_NAMES[b.tool]})`);
    }
    for (const r of pb.fileReads.topRepeated.slice(0, 3)) {
      lines.push(`    Re-read ${basename(r.path)} (${nf.format(r.repeatCount)} repeats · ${r.isMedia ? "media" : "code"} · ${TOOL_NAMES[r.tool]})`);
    }
    lines.push("");
  }

  const ccSchema = data.insights.schemaTax.claude;
  if (ccSchema && ccSchema.lowUseServers.length > 0) {
    lines.push("Low-use MCP servers (Claude Code)");
    for (const s of ccSchema.lowUseServers.slice(0, 6)) {
      const callsText = `${nf.format(s.calls)} ${s.calls === 1 ? "call" : "calls"}`;
      lines.push(`  ${s.server.padEnd(22)} ${String(s.declaredTools).padStart(3)} tools · ${s.sessionsPresent}/${ccSchema.sessionsWithShape} sessions · ${callsText} · ~${compactTokens(Math.round(s.schemaTokensPerTurn))} tok/turn`);
    }
    lines.push("");
  }

  if (data.insights.byBranch.length > 0) {
    lines.push("Top git branches");
    for (const br of data.insights.byBranch.slice(0, 5)) {
      const wait = br.thinkingMs > 0 ? ` · ${formatDuration(br.thinkingMs)} thinking` : "";
      lines.push(`  ${br.branch.padEnd(28)} ${usd(br.valueUsd).padStart(8)} (${count(br.sessions, "session", "sessions")} · ${count(br.events, "turn", "turns")}${wait} · ${br.tools.map((x) => TOOL_NAMES[x]).join(", ")})`);
    }
    lines.push("");
  }

  if (data.insights.hotFiles.length > 0) {
    lines.push("Hot workspace files");
    for (const f of data.insights.hotFiles.slice(0, 5)) {
      lines.push(`  ${f.path.padEnd(34)} ${nf.format(f.touches).padStart(4)} touches (${nf.format(f.reads)} reads · ${nf.format(f.writes)} writes · ${count(f.sessions, "session", "sessions")})`);
    }
    lines.push("");
  }

  if (data.insights.errorClusters.clusters.length > 0) {
    lines.push("Recurring tool error clusters");
    for (const c of data.insights.errorClusters.clusters.slice(0, 6)) {
      const streakNote = c.retryStreaks > 0 ? ` · ${count(c.retryStreaks, "retry streak", "retry streaks")}` : "";
      lines.push(`  ${c.name.padEnd(22)} ${nf.format(c.errors).padStart(5)} errors (${c.dominantCategory}${c.recoveryUsd > 0 ? ` · ${usd(c.recoveryUsd)} recovery` : ""}${streakNote} · ${TOOL_NAMES[c.tool]})`);
    }
    lines.push("");
  }

  if (agLaunches.total > 0 || ccSubagents.events > 0) {
    lines.push("Subagent & model routing");
    if (agLaunches.total > 0) {
      const modelParts = agLaunches.byModel.slice(0, 4).map((m) => `${m.model} ${nf.format(m.count)} (${Math.round(m.share * 100)}%)`).join(" · ");
      lines.push(`  Antigravity launches   ${nf.format(agLaunches.total)} total · ${modelParts}`);
      if (agLaunches.byTypeName.length > 0) {
        const typeParts = agLaunches.byTypeName.slice(0, 4).map((t) => `${t.typeName} ${nf.format(t.total)} (${nf.format(t.inheritCount)} inherit)`).join(" · ");
        lines.push(`  By subagent type       ${typeParts}`);
      }
    }
    if (ccSubagents.events > 0 && ccSubagents.byModel.length > 0) {
      const ccParts = ccSubagents.byModel.slice(0, 4).map((m) => `${m.label} ${Math.round(m.shareOfValue * 100)}% (${usd(m.valueUsd)})`).join(" · ");
      lines.push(`  Claude Code subagents  ${count(ccSubagents.events, "reply", "replies")} · ${ccParts}`);
    }
    lines.push("");
  }

  const actionable = data.insights.findings.filter((f) => f.kind === "waste" || f.kind === "lever");
  if (actionable.length > 0) {
    lines.push("Top findings");
    for (const f of actionable.slice(0, 5)) {
      lines.push(`  [${f.kind}] ${f.title}`);
      if (f.action) lines.push(`          ${f.action}`);
    }
    lines.push("");
  }

  if (data.parseHealth) {
    lines.push(`Parse health     ${formatParseHealthLine(data.parseHealth)}`);
    for (const w of data.parseHealth.warnings) lines.push(`  ! ${w}`);
    lines.push("");
  }

  lines.push(
    "Notes & caveats",
    "  - API list prices measure equivalent pay-as-you-go work, not what a flat subscription costs.",
    "  - Antigravity does not log billing tiers; pass --antigravity-plan-usd N to compute a plan multiple.",
    "  - Schema tokens estimate ~4 chars/token; payload amplification caps at compaction & actual cacheRead.",
  );

  return lines.join("\n").trimEnd();
}

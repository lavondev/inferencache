import { basename, extname, posix } from "node:path";
import type { Tool, UsageEvent } from "../usage.ts";
import type { Finding } from "../usage-insights.ts";
import { isExcludedFilePath, normalizeFilePath as normalizeWorkspaceFilePath, type FileTouch } from "./workflow-metrics.ts";

export const JUMBO_PAYLOAD_BYTES = 16_000;
const COMPACTION_MIN_PREV_CTX = 4_000;
const COMPACTION_DROP_RATIO = 0.6;
const MAX_TOP_PAYLOADS = 5;
const MAX_TOP_REPEATED = 10;

export const MEDIA_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".pdf"]);

const TOOL_DISPLAY_NAMES: Record<Tool, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
};

const TRUNCATED_RE = /<truncated\s+([\d,]+)\s+bytes>/gi;
const nf = new Intl.NumberFormat("en-US");

export interface ToolOutputRecord {
  tool: Tool;
  session: string;
  project: string | null;
  ts: number;
  turnKey?: string;
  toolName: string;
  bytes: number;
  truncated?: boolean;
  truncatedBytes?: number;
  mediaCount?: number;
  filePath?: string | null;
}

export interface FileAccessRecord {
  tool: Tool;
  session: string;
  project: string | null;
  ts: number;
  kind: "read" | "edit";
  toolName: string;
  path: string;
  rangeKey: string;
  isWholeFile: boolean;
  isMedia: boolean;
  bytes?: number;
}

export interface MediaAttachmentRecord {
  tool: Tool;
  session: string;
  ts: number;
  count: number;
}

export interface PayloadRecords {
  outputs: ToolOutputRecord[];
  fileAccesses: FileAccessRecord[];
  mediaAttachments?: MediaAttachmentRecord[];
}

export interface ToolPayloadBloat {
  tool: Tool;
  toolName: string;
  calls: number;
  totalBytes: number;
  jumboCount: number;
  jumboBytes: number;
  amplifiedTokens: number;
}

export interface FileReadCategoryStats {
  total: number;
  wholeFile: number;
  wholeFileShare: number;
  repeated: number;
  bytes: number;
}

export interface RepeatedFileSummary {
  tool: Tool;
  path: string;
  isMedia: boolean;
  totalReads: number;
  repeatCount: number;
  wholeFileReads: number;
  totalBytes: number;
  sessions: number;
}

export interface FileReadStats {
  total: number;
  wholeFile: number;
  wholeFileShare: number;
  repeated: number;
  media: FileReadCategoryStats;
  code: FileReadCategoryStats;
  topRepeated: RepeatedFileSummary[];
}

export interface JumboPayloadSample {
  tool: Tool;
  toolName: string;
  session: string;
  project: string;
  ts: number;
  bytes: number;
  estimatedTokens: number;
  remainingTurns: number;
  amplifiedTokens: number;
  path: string | null;
  truncated: boolean;
  mediaCount: number;
}

export interface AgentPayloadBloatSummary {
  tool: Tool;
  totalCalls: number;
  totalBytes: number;
  jumboCount: number;
  jumboBytes: number;
  amplifiedTokens: number;
  sessionCacheReadTokens: number;
  mediaAttachments: number;
  truncatedOutputs: number;
  truncatedBytes: number;
  fileReads: FileReadStats;
}

export interface PayloadBloatSummary {
  jumboThresholdBytes: number;
  totalCalls: number;
  totalBytes: number;
  jumboCount: number;
  jumboBytes: number;
  amplifiedTokens: number;
  mediaAttachments: number;
  truncatedOutputs: number;
  truncatedBytes: number;
  byAgent: AgentPayloadBloatSummary[];
  byTool: ToolPayloadBloat[];
  fileReads: FileReadStats;
  topPayloads: JumboPayloadSample[];
}

export interface ParsedFileOp {
  kind: "read" | "edit";
  path: string;
  isWholeFile: boolean;
  rangeKey: string;
  isMedia: boolean;
}

// ---- log extraction helpers ------------------------------------------------------------------------------------------

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const nonEmptyStr = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const finiteNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function normalizeFilePath(filePath: string): string {
  return posix.normalize(filePath.trim().replace(/\\/g, "/"));
}

export function isMediaPath(filePath: string): boolean {
  return MEDIA_EXTENSIONS.has(extname(filePath.trim()).toLowerCase());
}

export function formatBytes(bytes: number): string {
  if (bytes < 1_000) return `${Math.round(bytes)} B`;
  if (bytes < 1_000_000) {
    const kb = bytes / 1_000;
    return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, "")} KB`;
  }
  if (bytes < 1_000_000_000) {
    const mb = bytes / 1_000_000;
    return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1).replace(/\.0$/, "")} MB`;
  }
  const gb = bytes / 1_000_000_000;
  return `${gb.toFixed(2).replace(/\.?0+$/, "")} GB`;
}

function compactTokens(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(Math.round(n));
}

/**
 * Measures Claude Code tool_result text bytes and counts image blocks without
 * measuring base64 image payloads (images are billed by pixel dimensions, not
 * base64 text length, matching the Codex reader).
 */
export function measureClaudeToolResult(content: unknown): { bytes: number; mediaCount: number } {
  if (typeof content === "string") return { bytes: Buffer.byteLength(content, "utf8"), mediaCount: 0 };
  if (!Array.isArray(content)) {
    if (content === null || content === undefined) return { bytes: 0, mediaCount: 0 };
    return { bytes: Buffer.byteLength(JSON.stringify(content), "utf8"), mediaCount: 0 };
  }
  let bytes = 0;
  let mediaCount = 0;
  for (const item of content) {
    if (typeof item === "string") {
      bytes += Buffer.byteLength(item, "utf8");
      continue;
    }
    const block = obj(item);
    if (!block) continue;
    if (block["type"] === "text" && typeof block["text"] === "string") {
      bytes += Buffer.byteLength(block["text"], "utf8");
    } else if (block["type"] === "image") {
      mediaCount++;
    } else {
      bytes += Buffer.byteLength(JSON.stringify(block), "utf8");
    }
  }
  return { bytes, mediaCount };
}

export function measureClaudeToolResultBytes(content: unknown): number {
  return measureClaudeToolResult(content).bytes;
}

export function parseAntigravityGenericPayload(d: Record<string, unknown>): {
  bytes: number;
  truncated: boolean;
  truncatedBytes: number;
  mediaCount: number;
} {
  const content = typeof d["content"] === "string" ? d["content"] : "";
  let truncatedBytes = 0;
  TRUNCATED_RE.lastIndex = 0;
  for (let m = TRUNCATED_RE.exec(content); m !== null; m = TRUNCATED_RE.exec(content)) {
    const n = Number(m[1]!.replace(/,/g, ""));
    if (Number.isFinite(n) && n > 0) truncatedBytes += n;
  }
  const bytes = Buffer.byteLength(content, "utf8") + truncatedBytes;

  let mediaCount = 0;
  if (Array.isArray(d["media"])) {
    for (const item of d["media"]) {
      const m = obj(item);
      if (!m) continue;
      const mime = nonEmptyStr(m["mime_type"])?.toLowerCase();
      if (!mime || mime.startsWith("image/") || mime === "application/pdf") {
        mediaCount++;
      }
    }
  }
  return {
    bytes,
    truncated: truncatedBytes > 0,
    truncatedBytes,
    mediaCount,
  };
}

const CLAUDE_EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const AG_EDIT_TOOLS = new Set([
  "edit_file",
  "write_file",
  "multi_edit",
  "replace_file_content",
  "multi_replace_file_content",
  "write_to_file",
]);

export function extractClaudeFileOp(toolName: string, input: Record<string, unknown> | null): ParsedFileOp | null {
  if (toolName === "Read") {
    const rawPath = nonEmptyStr(input?.["file_path"]) ?? nonEmptyStr(input?.["path"]);
    if (!rawPath) return null;
    const path = normalizeFilePath(rawPath);
    if (isExcludedFilePath(path)) return null;
    const offset = finiteNum(input?.["offset"]);
    const limit = finiteNum(input?.["limit"]);
    const pages = nonEmptyStr(input?.["pages"]);
    const isWholeFile = offset === null && limit === null && pages === null;
    const rangeKey = isWholeFile ? "whole" : `${offset ?? ""}:${limit ?? ""}:${pages ?? ""}`;
    return { kind: "read", path, isWholeFile, rangeKey, isMedia: isMediaPath(path) };
  }
  if (CLAUDE_EDIT_TOOLS.has(toolName)) {
    const rawPath = nonEmptyStr(input?.["file_path"]) ?? nonEmptyStr(input?.["path"]) ?? nonEmptyStr(input?.["notebook_path"]);
    if (!rawPath) return null;
    const path = normalizeFilePath(rawPath);
    if (isExcludedFilePath(path)) return null;
    return { kind: "edit", path, isWholeFile: false, rangeKey: "", isMedia: isMediaPath(path) };
  }
  return null;
}

function parseAntigravityLineArg(v: unknown, unquote: (v: unknown) => string | null): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  const raw = unquote(v)?.trim();
  if (!raw || raw === "null" || raw === "undefined") return null;
  return raw;
}

export function extractAntigravityFileOp(
  toolName: string,
  args: Record<string, unknown> | null,
  unquote: (v: unknown) => string | null,
): ParsedFileOp | null {
  if (toolName === "read_file") {
    const rawPath =
      unquote(args?.["Path"]) ??
      unquote(args?.["path"]) ??
      unquote(args?.["AbsolutePath"]) ??
      unquote(args?.["TargetFile"]);
    if (!rawPath) return null;
    const path = normalizeFilePath(rawPath);
    if (isExcludedFilePath(path)) return null;
    const startLine = parseAntigravityLineArg(args?.["StartLine"], unquote);
    const endLine = parseAntigravityLineArg(args?.["EndLine"], unquote);
    const isWholeFile = startLine === null && endLine === null;
    const rangeKey = isWholeFile ? "whole" : `${startLine ?? ""}:${endLine ?? ""}`;
    return { kind: "read", path, isWholeFile, rangeKey, isMedia: isMediaPath(path) };
  }
  if (AG_EDIT_TOOLS.has(toolName)) {
    const rawPath =
      unquote(args?.["Path"]) ??
      unquote(args?.["path"]) ??
      unquote(args?.["AbsolutePath"]) ??
      unquote(args?.["TargetFile"]);
    if (!rawPath) return null;
    const path = normalizeFilePath(rawPath);
    if (isExcludedFilePath(path)) return null;
    return { kind: "edit", path, isWholeFile: false, rangeKey: "", isMedia: isMediaPath(path) };
  }
  return null;
}

const CODEX_READ_TOOLS = new Set(["read_file", "view_file", "view_image", "open_file"]);
const CODEX_WRITE_TOOLS = new Set([
  "write_file",
  "edit_file",
  "create_file",
  "replace_file_content",
  "multi_replace_file_content",
  "write_to_file",
]);
const CODEX_SHELL_TOOLS = new Set([
  "shell",
  "shell_command",
  "container.exec",
  "exec_command",
  "local_shell_call",
  "bash",
]);
const SAFE_DOTFILE_NAMES = new Set([".env.example", ".env.sample", ".env.template", ".env.dist"]);
const APPLY_PATCH_FILE_RE = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+?)\s*$/gm;
const SHELL_BIN_RE = /^(?:\/(?:usr\/)?(?:local\/)?bin\/)?(?:ba|z|da|k)?sh$/;
const CAT_FLAGS = new Set(["-n", "-b", "-s", "-e", "-t", "-v", "-A", "-E", "-T", "--number", "--squeeze-blank"]);
const SED_RANGE_RE = /^(\d+)(?:,(\d+|\$)|\+(\d+))?p(?:;\d+q)?$/;

function parseLineBound(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "string") {
    const t = v.trim();
    if (/^\d+$/.test(t)) return t;
  }
  return null;
}

function sanitizeCodexCandidatePath(rawPath: string, cwd: string | null | undefined, fromShell: boolean): string | null {
  const trimmed = rawPath.trim();
  if (
    !trimmed ||
    trimmed.startsWith("-") ||
    trimmed.startsWith("~") ||
    trimmed.includes("$") ||
    trimmed.includes("\0") ||
    trimmed.includes("\n") ||
    trimmed.includes("\r")
  ) {
    return null;
  }
  if (trimmed.includes("://") || /^(?:https?|file|ftp|ssh|git|mailto|data):/i.test(trimmed)) return null;
  if (/[*?[\]{}]/.test(trimmed)) return null;

  const rawSegments = trimmed.replace(/\\/g, "/").split("/");
  for (const seg of rawSegments) {
    if (!seg || seg === "." || seg === "..") continue;
    if (seg.startsWith(".")) {
      if (fromShell) return null;
      if (seg !== ".github" && !SAFE_DOTFILE_NAMES.has(seg.toLowerCase())) return null;
    }
  }

  const normalized = normalizeWorkspaceFilePath(trimmed, cwd);
  if (!normalized || isExcludedFilePath(normalized)) return null;
  if (
    normalized === "/dev/null" ||
    normalized.startsWith("/dev/") ||
    normalized.startsWith("/proc/") ||
    normalized.startsWith("/sys/")
  ) {
    return null;
  }

  for (const seg of normalized.split("/")) {
    if (!seg || seg === "." || seg === "..") continue;
    if (seg.startsWith(".")) {
      if (fromShell) return null;
      if (seg !== ".github" && !SAFE_DOTFILE_NAMES.has(seg.toLowerCase())) return null;
    }
  }
  return normalized;
}

function tokenizeSimpleShellCommand(script: string): string[] | null {
  const s = script.trim();
  if (!s || s.includes("\n") || s.includes("\r") || s.includes("\0")) return null;
  const tokens: string[] = [];
  let cur = "";
  let inToken = false;
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === " " || ch === "\t") {
      if (inToken) {
        tokens.push(cur);
        cur = "";
        inToken = false;
      }
      i++;
      continue;
    }
    if (ch === "|" || ch === "&" || ch === ";" || ch === ">" || ch === "<" || ch === "(" || ch === ")" || ch === "`" || ch === "$") {
      return null;
    }
    if (ch === "\\") {
      if (i + 1 >= s.length) return null;
      cur += s[i + 1]!;
      inToken = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      const close = s.indexOf("'", i + 1);
      if (close === -1) return null;
      cur += s.slice(i + 1, close);
      inToken = true;
      i = close + 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') {
        const c = s[j]!;
        if (c === "$" || c === "`") return null;
        if (c === "\\") {
          if (j + 1 >= s.length) return null;
          cur += s[j + 1]!;
          j += 2;
          continue;
        }
        cur += c;
        j++;
      }
      if (j >= s.length) return null;
      inToken = true;
      i = j + 1;
      continue;
    }
    cur += ch;
    inToken = true;
    i++;
  }
  if (inToken) tokens.push(cur);
  return tokens.length > 0 ? tokens : null;
}

/**
 * Splits `a && b; c` (and one command per line) into its commands, leaving quoted text alone. Null when the script uses
 * something this can't follow, such as a heredoc or a quote left open.
 */
function splitShellCommands(script: string): string[] | null {
  if (script.includes("<<")) return null;
  const parts: string[] = [];
  let start = 0;
  let quote: string | null = null;
  for (let i = 0; i < script.length; i++) {
    const ch = script[i]!;
    if (ch === "\\" && quote !== "'") {
      i++;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    const width = ch === ";" || ch === "\n" ? 1 : script.startsWith("&&", i) || script.startsWith("||", i) ? 2 : 0;
    if (width > 0) {
      parts.push(script.slice(start, i));
      i += width - 1;
      start = i + 1;
    }
  }
  if (quote !== null) return null;
  parts.push(script.slice(start));
  return parts.map((x) => x.trim()).filter((x) => x !== "");
}

/** Reads of single files in a script of several commands. It stops at a `cd`: paths after it are relative to elsewhere. */
function readsInScript(script: string, cwd: string | null | undefined): { ops: ParsedFileOp[]; touches: FileTouch[] } {
  const ops: ParsedFileOp[] = [];
  const touches: FileTouch[] = [];
  for (const command of splitShellCommands(script) ?? []) {
    if (/^(?:cd|pushd|popd)\b/.test(command)) break;
    const tokens = tokenizeSimpleShellCommand(command);
    if (!tokens) continue;
    const found = parseShellSingleFileRead(tokens, cwd);
    ops.push(...found.ops);
    touches.push(...found.touches);
  }
  return { ops, touches };
}

function extractPatchFileOps(patchText: string, cwd: string | null | undefined): { ops: ParsedFileOp[]; touches: FileTouch[] } {
  const ops: ParsedFileOp[] = [];
  const touches: FileTouch[] = [];
  const seen = new Set<string>();
  APPLY_PATCH_FILE_RE.lastIndex = 0;
  for (let m = APPLY_PATCH_FILE_RE.exec(patchText); m !== null; m = APPLY_PATCH_FILE_RE.exec(patchText)) {
    const path = sanitizeCodexCandidatePath(m[1]!, cwd, false);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    ops.push({ kind: "edit", path, isWholeFile: false, rangeKey: "", isMedia: isMediaPath(path) });
    touches.push({ path, op: "write" });
  }
  return { ops, touches };
}

function parseShellSingleFileRead(
  tokens: readonly string[],
  cwd: string | null | undefined,
): { ops: ParsedFileOp[]; touches: FileTouch[] } {
  if (tokens.length < 2) return { ops: [], touches: [] };
  const bin = tokens[0]!;
  if (bin.includes("/") && !/^\/(?:usr\/)?(?:local\/)?bin\//.test(bin)) return { ops: [], touches: [] };
  const cmd = basename(bin);

  if (cmd === "cat") {
    const files: string[] = [];
    let endOfFlags = false;
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (!endOfFlags && tok === "--") {
        endOfFlags = true;
        continue;
      }
      if (!endOfFlags && tok.startsWith("-")) {
        if (!CAT_FLAGS.has(tok)) return { ops: [], touches: [] };
        continue;
      }
      files.push(tok);
    }
    if (files.length !== 1) return { ops: [], touches: [] };
    const path = sanitizeCodexCandidatePath(files[0]!, cwd, true);
    if (!path) return { ops: [], touches: [] };
    return {
      ops: [{ kind: "read", path, isWholeFile: true, rangeKey: "whole", isMedia: isMediaPath(path) }],
      touches: [{ path, op: "read" }],
    };
  }

  if (cmd === "sed") {
    let quiet = false;
    let scriptArg: string | null = null;
    const positional: string[] = [];
    let endOfFlags = false;
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (!endOfFlags && tok === "--") {
        endOfFlags = true;
        continue;
      }
      if (!endOfFlags && tok.startsWith("-")) {
        if (tok === "-n" || tok === "--quiet" || tok === "--silent" || /^-[Ern]+$/.test(tok)) {
          if (tok.includes("n") || tok === "--quiet" || tok === "--silent") quiet = true;
          continue;
        }
        if (tok === "-e") {
          if (i + 1 >= tokens.length || scriptArg !== null) return { ops: [], touches: [] };
          scriptArg = tokens[++i]!;
          continue;
        }
        return { ops: [], touches: [] };
      }
      positional.push(tok);
    }
    if (!quiet) return { ops: [], touches: [] };
    if (scriptArg === null) {
      if (positional.length !== 2) return { ops: [], touches: [] };
      scriptArg = positional[0]!;
      positional.shift();
    } else if (positional.length !== 1) {
      return { ops: [], touches: [] };
    }
    const rm = SED_RANGE_RE.exec(scriptArg.trim());
    if (!rm) return { ops: [], touches: [] };
    const path = sanitizeCodexCandidatePath(positional[0]!, cwd, true);
    if (!path) return { ops: [], touches: [] };
    const start = rm[1]!;
    const end = rm[2] ?? (rm[3] ? `+${rm[3]}` : start);
    return {
      ops: [{ kind: "read", path, isWholeFile: false, rangeKey: `${start}:${end}`, isMedia: isMediaPath(path) }],
      touches: [{ path, op: "read" }],
    };
  }

  if (cmd === "head" || cmd === "tail") {
    let rangeSpec = "default";
    const files: string[] = [];
    let endOfFlags = false;
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (!endOfFlags && tok === "--") {
        endOfFlags = true;
        continue;
      }
      if (!endOfFlags && tok.startsWith("-")) {
        if (tok === "-n" || tok === "-c" || tok === "--lines" || tok === "--bytes") {
          const next = tokens[++i];
          if (!next || !/^[+-]?\d+$/.test(next)) return { ops: [], touches: [] };
          rangeSpec = `${tok.replace(/^-+/, "")}:${next}`;
          continue;
        }
        if (/^-[nc][+-]?\d+$/.test(tok)) {
          rangeSpec = `${tok[1]}:${tok.slice(2)}`;
          continue;
        }
        if (/^--(?:lines|bytes)=[+-]?\d+$/.test(tok)) {
          rangeSpec = tok.slice(2).replace("=", ":");
          continue;
        }
        if (/^-\d+$/.test(tok)) {
          rangeSpec = `n:${tok.slice(1)}`;
          continue;
        }
        if (tok === "-q" || tok === "--quiet" || tok === "--silent" || tok === "-v" || tok === "--verbose") {
          continue;
        }
        return { ops: [], touches: [] };
      }
      files.push(tok);
    }
    if (files.length !== 1) return { ops: [], touches: [] };
    const path = sanitizeCodexCandidatePath(files[0]!, cwd, true);
    if (!path) return { ops: [], touches: [] };
    return {
      ops: [{ kind: "read", path, isWholeFile: false, rangeKey: `${cmd}:${rangeSpec}`, isMedia: isMediaPath(path) }],
      touches: [{ path, op: "read" }],
    };
  }

  return { ops: [], touches: [] };
}

export function extractCodexFileOp(
  toolName: string,
  rawArgs: unknown,
  cwd?: string | null,
): { ops: ParsedFileOp[]; touches: FileTouch[] } {
  let argsObj: Record<string, unknown> | null = null;
  let rawText: string | null = null;
  if (typeof rawArgs === "string") {
    const trimmed = rawArgs.trim();
    if (trimmed.startsWith("{")) {
      try {
        argsObj = obj(JSON.parse(trimmed));
      } catch {
        rawText = rawArgs;
      }
    } else {
      rawText = rawArgs;
    }
  } else {
    argsObj = obj(rawArgs);
  }

  const actionObj = obj(argsObj?.["action"]);
  const baseObj = actionObj ?? argsObj;
  const argCwd =
    nonEmptyStr(baseObj?.["workdir"]) ??
    nonEmptyStr(baseObj?.["working_directory"]) ??
    nonEmptyStr(baseObj?.["cwd"]) ??
    nonEmptyStr(argsObj?.["workdir"]) ??
    nonEmptyStr(argsObj?.["working_directory"]) ??
    nonEmptyStr(argsObj?.["cwd"]);
  const effectiveCwd = argCwd && (argCwd.startsWith("/") || /^[A-Za-z]:[\\/]/.test(argCwd)) ? argCwd : cwd;

  const extractExplicitPath = (): string | null =>
    nonEmptyStr(baseObj?.["file_path"]) ??
    nonEmptyStr(baseObj?.["path"]) ??
    nonEmptyStr(baseObj?.["file"]) ??
    nonEmptyStr(baseObj?.["filepath"]) ??
    nonEmptyStr(baseObj?.["target_file"]) ??
    nonEmptyStr(baseObj?.["image_path"]) ??
    nonEmptyStr(baseObj?.["Path"]) ??
    nonEmptyStr(baseObj?.["TargetFile"]) ??
    nonEmptyStr(baseObj?.["AbsolutePath"]);

  if (CODEX_READ_TOOLS.has(toolName)) {
    const rawPath = extractExplicitPath();
    if (!rawPath) return { ops: [], touches: [] };
    const path = sanitizeCodexCandidatePath(rawPath, effectiveCwd, false);
    if (!path) return { ops: [], touches: [] };
    const offset = parseLineBound(baseObj?.["offset"]);
    const limit = parseLineBound(baseObj?.["limit"]);
    const startLine =
      parseLineBound(baseObj?.["start_line"]) ??
      parseLineBound(baseObj?.["startLine"]) ??
      parseLineBound(baseObj?.["StartLine"]) ??
      parseLineBound(baseObj?.["line_start"]);
    const endLine =
      parseLineBound(baseObj?.["end_line"]) ??
      parseLineBound(baseObj?.["endLine"]) ??
      parseLineBound(baseObj?.["EndLine"]) ??
      parseLineBound(baseObj?.["line_end"]);
    const pages = nonEmptyStr(baseObj?.["pages"]);
    const isWholeFile = offset === null && limit === null && startLine === null && endLine === null && pages === null;
    const rangeKey = isWholeFile
      ? "whole"
      : `${startLine ?? offset ?? ""}:${endLine ?? limit ?? ""}:${pages ?? ""}`;
    return {
      ops: [{ kind: "read", path, isWholeFile, rangeKey, isMedia: isMediaPath(path) }],
      touches: [{ path, op: "read" }],
    };
  }

  if (CODEX_WRITE_TOOLS.has(toolName)) {
    const rawPath = extractExplicitPath();
    if (!rawPath) return { ops: [], touches: [] };
    const path = sanitizeCodexCandidatePath(rawPath, effectiveCwd, false);
    if (!path) return { ops: [], touches: [] };
    return {
      ops: [{ kind: "edit", path, isWholeFile: false, rangeKey: "", isMedia: isMediaPath(path) }],
      touches: [{ path, op: "write" }],
    };
  }

  if (toolName === "apply_patch") {
    let patchText =
      rawText ??
      nonEmptyStr(baseObj?.["input"]) ??
      nonEmptyStr(baseObj?.["patch"]) ??
      nonEmptyStr(baseObj?.["diff"]) ??
      nonEmptyStr(baseObj?.["content"]);
    if (!patchText) {
      const cmdArr = Array.isArray(baseObj?.["cmd"])
        ? baseObj["cmd"]
        : Array.isArray(baseObj?.["command"])
          ? baseObj["command"]
          : null;
      if (cmdArr && cmdArr.length >= 2 && typeof cmdArr[1] === "string") {
        patchText = cmdArr[1];
      }
    }
    return patchText ? extractPatchFileOps(patchText, effectiveCwd) : { ops: [], touches: [] };
  }

  if (CODEX_SHELL_TOOLS.has(toolName)) {
    const rawCmd = baseObj?.["command"] ?? baseObj?.["cmd"] ?? rawText;
    let script: string | null = null;
    let directTokens: string[] | null = null;
    if (typeof rawCmd === "string") {
      script = rawCmd;
    } else if (Array.isArray(rawCmd) && rawCmd.every((x) => typeof x === "string")) {
      const argv = rawCmd as string[];
      if (argv.length >= 3 && SHELL_BIN_RE.test(argv[0]!) && (argv[1] === "-c" || argv[1] === "-lc")) {
        script = argv[2]!;
      } else if (argv.length >= 2 && argv[0] === "apply_patch") {
        return extractPatchFileOps(argv[1]!, effectiveCwd);
      } else if (argv.length >= 2 && !argv.some((a) => a.includes("$") || a.includes("\n") || a.includes("\r"))) {
        directTokens = argv;
      }
    }
    if (script !== null) {
      const trimmedScript = script.trim();
      if (/^apply_patch\b/.test(trimmedScript) && trimmedScript.includes("*** Begin Patch")) {
        return extractPatchFileOps(trimmedScript, effectiveCwd);
      }
      const tokens = tokenizeSimpleShellCommand(trimmedScript);
      return tokens ? parseShellSingleFileRead(tokens, effectiveCwd) : readsInScript(trimmedScript, effectiveCwd);
    }
    if (directTokens !== null) {
      return parseShellSingleFileRead(directTokens, effectiveCwd);
    }
  }

  return { ops: [], touches: [] };
}

// ---- analysis --------------------------------------------------------------------------------------------------------

const contextOf = (e: UsageEvent): number =>
  e.usage.input + e.usage.cacheRead + e.usage.cacheWrite5m + e.usage.cacheWrite1h;

interface SessionTurnTimeline {
  turns: UsageEvent[];
  turnIndexByKey: Map<string, number>;
  endIdx: number[];
  cachePrefix: number[];
  sessionCacheRead: number;
}

function buildTimeline(events: readonly UsageEvent[]): SessionTurnTimeline {
  const turns = [...events].sort((a, b) => a.ts - b.ts);
  const m = turns.length;
  const turnIndexByKey = new Map<string, number>();
  const endIdx = new Array<number>(m);
  const cachePrefix = new Array<number>(m + 1).fill(0);

  let currentEnd = m - 1;
  for (let k = m - 1; k >= 0; k--) {
    endIdx[k] = currentEnd;
    if (k > 0) {
      const prevCtx = contextOf(turns[k - 1]!);
      const currCtx = contextOf(turns[k]!);
      if (prevCtx >= COMPACTION_MIN_PREV_CTX && currCtx < prevCtx * COMPACTION_DROP_RATIO) {
        currentEnd = k - 1;
      }
    }
  }

  for (let k = 0; k < m; k++) {
    const t = turns[k]!;
    if (t.turnKey) turnIndexByKey.set(t.turnKey, k);
    cachePrefix[k + 1] = cachePrefix[k]! + t.usage.cacheRead;
  }

  return {
    turns,
    turnIndexByKey,
    endIdx,
    cachePrefix,
    sessionCacheRead: cachePrefix[m]!,
  };
}

function findTurnIndex(timeline: SessionTurnTimeline, output: ToolOutputRecord): number {
  if (output.turnKey) {
    const exact = timeline.turnIndexByKey.get(output.turnKey);
    if (exact !== undefined) return exact;
  }
  const { turns } = timeline;
  let lo = 0;
  let hi = turns.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (turns[mid]!.ts <= output.ts) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

interface MutableCategory {
  total: number;
  wholeFile: number;
  repeated: number;
  bytes: number;
}

interface MutableFileReads {
  total: number;
  wholeFile: number;
  repeated: number;
  media: MutableCategory;
  code: MutableCategory;
  files: Map<
    string,
    {
      tool: Tool;
      path: string;
      isMedia: boolean;
      totalReads: number;
      repeatCount: number;
      wholeFileReads: number;
      totalBytes: number;
      sessions: Set<string>;
    }
  >;
}

function emptyFileReads(): MutableFileReads {
  return {
    total: 0,
    wholeFile: 0,
    repeated: 0,
    media: { total: 0, wholeFile: 0, repeated: 0, bytes: 0 },
    code: { total: 0, wholeFile: 0, repeated: 0, bytes: 0 },
    files: new Map(),
  };
}

function finalizeFileReads(acc: MutableFileReads, short: (p: string) => string): FileReadStats {
  const topRepeated: RepeatedFileSummary[] = [...acc.files.values()]
    .filter((f) => f.repeatCount > 0)
    .map((f) => ({
      tool: f.tool,
      path: short(f.path),
      isMedia: f.isMedia,
      totalReads: f.totalReads,
      repeatCount: f.repeatCount,
      wholeFileReads: f.wholeFileReads,
      totalBytes: f.totalBytes,
      sessions: f.sessions.size,
    }))
    .sort((a, b) => b.repeatCount - a.repeatCount || b.totalBytes - a.totalBytes || b.totalReads - a.totalReads)
    .slice(0, MAX_TOP_REPEATED);

  return {
    total: acc.total,
    wholeFile: acc.wholeFile,
    wholeFileShare: acc.total > 0 ? acc.wholeFile / acc.total : 0,
    repeated: acc.repeated,
    media: {
      total: acc.media.total,
      wholeFile: acc.media.wholeFile,
      wholeFileShare: acc.media.total > 0 ? acc.media.wholeFile / acc.media.total : 0,
      repeated: acc.media.repeated,
      bytes: acc.media.bytes,
    },
    code: {
      total: acc.code.total,
      wholeFile: acc.code.wholeFile,
      wholeFileShare: acc.code.total > 0 ? acc.code.wholeFile / acc.code.total : 0,
      repeated: acc.code.repeated,
      bytes: acc.code.bytes,
    },
    topRepeated,
  };
}

export function analyzePayloadBloat(
  events: readonly UsageEvent[],
  payloads: PayloadRecords | undefined,
  short: (path: string) => string,
): PayloadBloatSummary {
  const eventsBySession = new Map<string, UsageEvent[]>();
  const cacheReadByTool = new Map<Tool, number>();
  for (const e of events) {
    cacheReadByTool.set(e.tool, (cacheReadByTool.get(e.tool) ?? 0) + e.usage.cacheRead);
    const sk = `${e.tool}\0${e.session}`;
    const list = eventsBySession.get(sk);
    if (list) list.push(e);
    else eventsBySession.set(sk, [e]);
  }

  const timelines = new Map<string, SessionTurnTimeline>();
  for (const [sk, list] of eventsBySession) {
    timelines.set(sk, buildTimeline(list));
  }

  const outputs = payloads?.outputs ?? [];
  const fileAccesses = payloads?.fileAccesses ?? [];
  const mediaAttachments = payloads?.mediaAttachments ?? [];

  interface AgentAcc {
    tool: Tool;
    totalCalls: number;
    totalBytes: number;
    jumboCount: number;
    jumboBytes: number;
    amplifiedTokens: number;
    mediaAttachments: number;
    truncatedOutputs: number;
    truncatedBytes: number;
    fileReads: MutableFileReads;
  }

  const agentMap = new Map<Tool, AgentAcc>();
  const ensureAgent = (tool: Tool): AgentAcc => {
    let a = agentMap.get(tool);
    if (!a) {
      a = {
        tool,
        totalCalls: 0,
        totalBytes: 0,
        jumboCount: 0,
        jumboBytes: 0,
        amplifiedTokens: 0,
        mediaAttachments: 0,
        truncatedOutputs: 0,
        truncatedBytes: 0,
        fileReads: emptyFileReads(),
      };
      agentMap.set(tool, a);
    }
    return a;
  };

  const toolMap = new Map<string, ToolPayloadBloat>();
  const ensureTool = (tool: Tool, toolName: string): ToolPayloadBloat => {
    const k = `${tool}\0${toolName}`;
    let t = toolMap.get(k);
    if (!t) {
      t = { tool, toolName, calls: 0, totalBytes: 0, jumboCount: 0, jumboBytes: 0, amplifiedTokens: 0 };
      toolMap.set(k, t);
    }
    return t;
  };

  // Group outputs by session so downstream re-read amplification is bounded both per-output and session-wide.
  const outputsBySession = new Map<string, ToolOutputRecord[]>();
  for (const o of outputs) {
    const sk = `${o.tool}\0${o.session}`;
    const list = outputsBySession.get(sk);
    if (list) list.push(o);
    else outputsBySession.set(sk, [o]);
  }

  const globalFileReads = emptyFileReads();
  const jumboSamples: JumboPayloadSample[] = [];
  let totalCalls = 0;
  let totalBytes = 0;
  let jumboCount = 0;
  let jumboBytes = 0;
  let totalAmplified = 0;
  let totalMediaAttachments = 0;
  let totalTruncatedOutputs = 0;
  let totalTruncatedBytes = 0;

  for (const [sk, sessionOutputs] of outputsBySession) {
    const timeline = timelines.get(sk);
    const sessionJumbos: {
      output: ToolOutputRecord;
      estimatedTokens: number;
      remainingTurns: number;
      amplifiedTokens: number;
    }[] = [];

    for (const o of sessionOutputs) {
      const agent = ensureAgent(o.tool);
      const tStat = ensureTool(o.tool, o.toolName);
      totalCalls++;
      totalBytes += o.bytes;
      agent.totalCalls++;
      agent.totalBytes += o.bytes;
      tStat.calls++;
      tStat.totalBytes += o.bytes;

      const mediaCount = o.mediaCount ?? 0;
      if (mediaCount > 0) {
        totalMediaAttachments += mediaCount;
        agent.mediaAttachments += mediaCount;
      }
      if (o.truncated) {
        const tb = o.truncatedBytes ?? 0;
        totalTruncatedOutputs++;
        totalTruncatedBytes += tb;
        agent.truncatedOutputs++;
        agent.truncatedBytes += tb;
      }

      if (o.bytes >= JUMBO_PAYLOAD_BYTES) {
        jumboCount++;
        jumboBytes += o.bytes;
        agent.jumboCount++;
        agent.jumboBytes += o.bytes;
        tStat.jumboCount++;
        tStat.jumboBytes += o.bytes;

        const estimatedTokens = Math.round(o.bytes / 4);
        let remainingTurns = 0;
        let subsequentCacheRead = 0;
        if (timeline && timeline.turns.length > 0) {
          const i = findTurnIndex(timeline, o);
          if (i >= 0) {
            const end = timeline.endIdx[i]!;
            remainingTurns = Math.max(0, end - i);
            subsequentCacheRead = Math.max(0, timeline.cachePrefix[end + 1]! - timeline.cachePrefix[i + 1]!);
          } else {
            const end = timeline.endIdx[0]!;
            remainingTurns = end + 1;
            subsequentCacheRead = Math.max(0, timeline.cachePrefix[end + 1]!);
          }
        }
        const bounded = Math.min(estimatedTokens * remainingTurns, subsequentCacheRead);
        sessionJumbos.push({
          output: o,
          estimatedTokens,
          remainingTurns,
          amplifiedTokens: bounded,
        });
      }
    }

    if (sessionJumbos.length > 0) {
      const sessionCacheRead = timeline?.sessionCacheRead ?? 0;
      const sumBounded = sessionJumbos.reduce((acc, j) => acc + j.amplifiedTokens, 0);
      if (sumBounded > sessionCacheRead && sumBounded > 0) {
        const ratio = sessionCacheRead / sumBounded;
        let budget = sessionCacheRead;
        for (const item of sessionJumbos) {
          const scaled = Math.min(budget, Math.floor(item.amplifiedTokens * ratio));
          item.amplifiedTokens = scaled;
          budget -= scaled;
        }
      }

      for (const item of sessionJumbos) {
        const o = item.output;
        totalAmplified += item.amplifiedTokens;
        ensureAgent(o.tool).amplifiedTokens += item.amplifiedTokens;
        ensureTool(o.tool, o.toolName).amplifiedTokens += item.amplifiedTokens;
        jumboSamples.push({
          tool: o.tool,
          toolName: o.toolName,
          session: o.session,
          project: o.project === null ? "(unknown folder)" : short(o.project),
          ts: o.ts,
          bytes: o.bytes,
          estimatedTokens: item.estimatedTokens,
          remainingTurns: item.remainingTurns,
          amplifiedTokens: item.amplifiedTokens,
          path: o.filePath ? short(o.filePath) : null,
          truncated: Boolean(o.truncated),
          mediaCount: o.mediaCount ?? 0,
        });
      }
    }
  }

  for (const m of mediaAttachments) {
    if (m.count <= 0) continue;
    totalMediaAttachments += m.count;
    ensureAgent(m.tool).mediaAttachments += m.count;
  }

  // Track file reads and unchanged intra-session repeats (clearing seen set on Edit/Write/MultiEdit).
  const accessesBySession = new Map<string, FileAccessRecord[]>();
  for (const f of fileAccesses) {
    const sk = `${f.tool}\0${f.session}`;
    const list = accessesBySession.get(sk);
    if (list) list.push(f);
    else accessesBySession.set(sk, [f]);
  }

  for (const list of accessesBySession.values()) {
    const sorted = [...list].sort((a, b) => a.ts - b.ts);
    const seenByPath = new Map<string, Set<string>>();

    for (const access of sorted) {
      if (access.kind === "edit") {
        seenByPath.delete(access.path);
        continue;
      }
      const agent = ensureAgent(access.tool);
      let seenRanges = seenByPath.get(access.path);
      const isRepeat = seenRanges !== undefined && seenRanges.has(access.rangeKey);
      if (!seenRanges) {
        seenRanges = new Set<string>();
        seenByPath.set(access.path, seenRanges);
      }
      seenRanges.add(access.rangeKey);

      const bytes = access.bytes ?? 0;
      for (const target of [globalFileReads, agent.fileReads]) {
        target.total++;
        if (access.isWholeFile) target.wholeFile++;
        if (isRepeat) target.repeated++;
        const cat = access.isMedia ? target.media : target.code;
        cat.total++;
        if (access.isWholeFile) cat.wholeFile++;
        if (isRepeat) cat.repeated++;
        cat.bytes += bytes;

        const fk = `${access.tool}\0${access.path}`;
        let fileAgg = target.files.get(fk);
        if (!fileAgg) {
          fileAgg = {
            tool: access.tool,
            path: access.path,
            isMedia: access.isMedia,
            totalReads: 0,
            repeatCount: 0,
            wholeFileReads: 0,
            totalBytes: 0,
            sessions: new Set<string>(),
          };
          target.files.set(fk, fileAgg);
        }
        fileAgg.totalReads++;
        if (isRepeat) fileAgg.repeatCount++;
        if (access.isWholeFile) fileAgg.wholeFileReads++;
        fileAgg.totalBytes += bytes;
        fileAgg.sessions.add(access.session);
      }
    }
  }

  const byAgent: AgentPayloadBloatSummary[] = [...agentMap.values()]
    .map((a) => ({
      tool: a.tool,
      totalCalls: a.totalCalls,
      totalBytes: a.totalBytes,
      jumboCount: a.jumboCount,
      jumboBytes: a.jumboBytes,
      amplifiedTokens: a.amplifiedTokens,
      sessionCacheReadTokens: cacheReadByTool.get(a.tool) ?? 0,
      mediaAttachments: a.mediaAttachments,
      truncatedOutputs: a.truncatedOutputs,
      truncatedBytes: a.truncatedBytes,
      fileReads: finalizeFileReads(a.fileReads, short),
    }))
    .sort((a, b) => b.totalBytes - a.totalBytes || b.fileReads.total - a.fileReads.total);

  const byTool: ToolPayloadBloat[] = [...toolMap.values()].sort(
    (a, b) => b.totalBytes - a.totalBytes || b.jumboBytes - a.jumboBytes || b.calls - a.calls,
  );

  jumboSamples.sort((a, b) => b.amplifiedTokens - a.amplifiedTokens || b.bytes - a.bytes);

  return {
    jumboThresholdBytes: JUMBO_PAYLOAD_BYTES,
    totalCalls,
    totalBytes,
    jumboCount,
    jumboBytes,
    amplifiedTokens: totalAmplified,
    mediaAttachments: totalMediaAttachments,
    truncatedOutputs: totalTruncatedOutputs,
    truncatedBytes: totalTruncatedBytes,
    byAgent,
    byTool,
    fileReads: finalizeFileReads(globalFileReads, short),
    topPayloads: jumboSamples.slice(0, MAX_TOP_PAYLOADS),
  };
}

export function payloadBloatFinding(
  agent: AgentPayloadBloatSummary,
  allTools: readonly ToolPayloadBloat[],
): Finding | null {
  const mineTools = allTools.filter((t) => t.tool === agent.tool);
  const significant =
    (agent.jumboCount >= 2 && agent.jumboBytes >= 32_000) ||
    agent.amplifiedTokens >= 40_000 ||
    agent.fileReads.media.repeated >= 2 ||
    agent.fileReads.repeated >= 5 ||
    agent.mediaAttachments >= 10 ||
    agent.truncatedOutputs >= 10;
  if (!significant) return null;

  const toolName = TOOL_DISPLAY_NAMES[agent.tool];
  const topTool = mineTools[0];
  const topRep = agent.fileReads.topRepeated[0];

  let title: string;
  if (agent.jumboCount > 0 && topTool && agent.fileReads.media.repeated >= 2) {
    title = `Jumbo ${topTool.toolName} outputs (${formatBytes(agent.jumboBytes)}) and ${nf.format(agent.fileReads.media.repeated)} repeated media reads bloated ${toolName}`;
  } else if (agent.jumboCount > 0 && topTool) {
    title = `${nf.format(agent.jumboCount)} jumbo outputs led by ${topTool.toolName} (${formatBytes(agent.jumboBytes)}) bloated ${toolName}`;
  } else if (agent.fileReads.media.repeated >= 2) {
    title = `${nf.format(agent.fileReads.media.repeated)} repeated media/screenshot reads bloated ${toolName}`;
  } else if (agent.fileReads.repeated >= 5) {
    title = `${nf.format(agent.fileReads.repeated)} repeated unchanged file reads bloated ${toolName}`;
  } else {
    title = `${toolName} logged ${nf.format(agent.mediaAttachments)} media images and ${nf.format(agent.truncatedOutputs)} truncated outputs`;
  }

  let figure: string;
  let figureNote: string;
  if (agent.amplifiedTokens > 0) {
    figure = compactTokens(agent.amplifiedTokens);
    figureNote = "bounded downstream re-read tokens";
  } else if (agent.jumboBytes > 0) {
    figure = formatBytes(agent.jumboBytes);
    figureNote = `across ${nf.format(agent.jumboCount)} jumbo outputs (≥16 KB)`;
  } else if (agent.fileReads.media.repeated > 0) {
    figure = nf.format(agent.fileReads.media.repeated);
    figureNote = "repeated media reads";
  } else if (agent.fileReads.repeated > 0) {
    figure = nf.format(agent.fileReads.repeated);
    figureNote = "repeated file reads";
  } else {
    figure = nf.format(agent.mediaAttachments || agent.truncatedOutputs);
    figureNote = agent.mediaAttachments > 0 ? "media image attachments" : "truncated outputs";
  }

  const parts: string[] = [];
  if (agent.jumboCount > 0) {
    parts.push(
      `${nf.format(agent.jumboCount)} tool outputs were ≥16 KB (${formatBytes(agent.jumboBytes)} of ${formatBytes(agent.totalBytes)} total)`,
    );
  }
  if (agent.amplifiedTokens > 0) {
    parts.push(
      `driving up to ${compactTokens(agent.amplifiedTokens)} bounded downstream re-read tokens across later turns`,
    );
  }
  if (agent.fileReads.total > 0) {
    parts.push(
      `${Math.round(agent.fileReads.wholeFileShare * 100)}% of ${nf.format(agent.fileReads.total)} file reads pulled whole files without line ranges`,
    );
  }
  if (agent.fileReads.media.repeated > 0) {
    parts.push(
      `${nf.format(agent.fileReads.media.repeated)} unchanged media/screenshot re-reads stayed in context`,
    );
  }
  if (agent.mediaAttachments > 0 || agent.truncatedOutputs > 0) {
    parts.push(
      `${nf.format(agent.mediaAttachments)} media attachments and ${nf.format(agent.truncatedOutputs)} truncated outputs were logged`,
    );
  }
  const summary = `${parts.join("; ")}. Large payloads and screenshots dumped early in a session get re-read on every turn that follows until compaction.`;

  const evidence: { label: string; value: string }[] = [];
  for (const t of mineTools.slice(0, 3)) {
    const jumboNote = t.jumboCount > 0 ? ` · ${nf.format(t.jumboCount)} jumbo` : "";
    const ampNote = t.amplifiedTokens > 0 ? ` · ${compactTokens(t.amplifiedTokens)} re-read tok` : "";
    evidence.push({
      label: t.toolName,
      value: `${formatBytes(t.totalBytes)} across ${nf.format(t.calls)} calls${jumboNote}${ampNote}`,
    });
  }
  if (agent.fileReads.total > 0) {
    evidence.push({
      label: "File reads",
      value: `${nf.format(agent.fileReads.total)} total · ${Math.round(agent.fileReads.wholeFileShare * 100)}% whole-file · ${nf.format(agent.fileReads.repeated)} repeated`,
    });
  }
  if (topRep) {
    evidence.push({
      label: agent.fileReads.media.repeated > 0 ? "Top repeated media/file" : "Top repeated file",
      value: `${basename(topRep.path)} (${nf.format(topRep.repeatCount)} repeats / ${nf.format(topRep.totalReads)} reads)`,
    });
  }
  if (agent.mediaAttachments > 0 || agent.truncatedOutputs > 0) {
    evidence.push({
      label: "Media & truncations",
      value: `${nf.format(agent.mediaAttachments)} media images · ${nf.format(agent.truncatedOutputs)} truncated outputs`,
    });
  }

  const actions: string[] = [];
  if (agent.fileReads.wholeFileShare >= 0.5 || (topTool && /^(Read|read_file|view_file)$/i.test(topTool.toolName))) {
    actions.push(
      agent.tool === "antigravity"
        ? "Pass StartLine/EndLine on read_file instead of loading whole files."
        : agent.tool === "codex"
          ? "Use ranged file reads (sed -n or offset/limit) instead of loading whole files."
          : "Pass offset/limit on Read instead of loading whole files.",
    );
  }
  if (agent.fileReads.media.repeated > 0 || agent.mediaAttachments > 0) {
    actions.push("Avoid re-reading unchanged .png/screenshot files and summarize or compact after heavy visual/browser steps.");
  }
  if (topTool && /bash|command|shell|exec|browser|computer/i.test(topTool.toolName)) {
    actions.push(`Filter or truncate verbose ${topTool.toolName} outputs (tail, head, or compact selectors) before returning them to context.`);
  }
  if (actions.length === 0) {
    actions.push("Trim oversized tool outputs before they enter context and avoid re-reading unchanged files.");
  }

  return {
    id: `${agent.tool}-payload-bloat`,
    tool: agent.tool,
    kind: "lever",
    title,
    figure,
    figureNote,
    summary,
    evidence,
    action: actions.join(" "),
    command: null,
  };
}

import { constants as fsConstants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { AGENT_PREAMBLE, dropWrappers, inside, messageText } from "./session-titles.ts";
import { TOOL_NAMES, type Tool } from "./usage.ts";

// A resume brief: what a session was asked, where it stopped and which files it changed, short enough to paste into a
// fresh thread instead of paying to send a long, cold one again. It is put together from the session's own log by plain
// rules, with no model involved, only when someone asks for it on the dashboard. It holds private text, so it is never
// part of the usage data, `usage --json` or the page's export.

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

const READ_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
const CHUNK_BYTES = 1 << 20;
const MAX_LINE_BYTES = 16 << 20;
/** How much of one message is kept. */
const MAX_TEXT = 64 << 10;

// ---- hiding secrets --------------------------------------------------------------------------------------------------

/** Values with a shape only keys and tokens have. */
const KEY_SHAPES =
  /\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|npm_\w{30,}|hf_\w{20,}|A[KS]IA[A-Z0-9]{16}|AIza[\w-]{30,}|xox[a-z]-[\w-]{10,}|[rs]k_(?:live|test)_\w{10,}|sb_secret_\w+|eyJ[\w-]{10,}\.[\w-]+\.[\w-]+)/g;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
/** The password in https://user:password@host. */
const URL_PASSWORD = /(:\/\/[^\s:/@]*:)[^\s@/]+(?=@)/g;
const BEARER = /\b(Bearer\s+)[\w.~+/-]{16,}=*/g;
/** `password: hunter22`, `API_KEY="abc123"`: a value with a digit after a name that says it is secret. */
const NAMED_SECRET = /((?:passw(?:or)?d|passcode|passphrase|secret|token|api[_-]?key|access[_-]?key)["'`*]*\s*[:=]\s*["'`*]*)(?=[^\s"'`*<>()[\]]*\d)[^\s"'`*<>()[\],;]{6,}/gi;
/** Passwords as agents write them in a reply. They are hidden everywhere else in the brief too. */
const PASSWORDS = [/pass(?:w(?:or)?d|code|phrase)(?:\s+(?:is|was|to))?[^\p{L}\p{N}]{1,12}([^\s`"'*<>()]{6,})/giu, /\S+@\S+?`?\s*\/\s*`([^`\s]{6,})`/g];

/** Returns a function that hides what looks like a password or key, given every text the brief is made from. */
export function secretHider(texts: readonly string[]): (text: string) => string {
  const known = new Set<string>();
  for (const text of texts) {
    for (const pattern of PASSWORDS) {
      for (const m of text.matchAll(pattern)) {
        const value = m[1]!.replace(/[.,;:]+$/, "");
        if (value.length >= 6 && /[\d!@#$%^&]/.test(value) && /\p{L}/u.test(value)) known.add(value);
      }
    }
  }
  const longestFirst = [...known].sort((a, b) => b.length - a.length);
  return (text) => {
    let out = text;
    for (const value of longestFirst) out = out.replaceAll(value, "[password hidden]");
    return out
      .replace(PRIVATE_KEY, "[key hidden]")
      .replace(KEY_SHAPES, "[key hidden]")
      .replace(URL_PASSWORD, "$1[password hidden]")
      .replace(BEARER, "$1[key hidden]")
      .replace(NAMED_SECRET, "$1[hidden]");
  };
}

// ---- reading a session -----------------------------------------------------------------------------------------------

type EventKind = "ask" | "reply" | "ran";
interface LogEvent {
  ts: number;
  kind: EventKind;
  text: string;
}

interface SessionRecord {
  events: LogEvent[];
  /** Files the agent's edit tools wrote, and when. */
  edited: Map<string, number>;
  commands: string[];
  folders: string[];
  /** The latest summary Claude Code wrote when it compacted the session. */
  summary: { ts: number; text: string } | null;
  contextTokens: number;
}

/** Lines worth parsing. The rest, mostly tool output, is skipped unread. */
const MARKERS: Record<Tool, readonly string[]> = {
  claude: ['"user"', '"assistant"'],
  codex: ['"message"', '"task_complete"', '"turn_context"', '"token_count"', '"token_usage_record"', '"FileChange"', '"CommandExecution"', '"patch_apply_end"', '"exec_command_end"'],
  antigravity: ['"USER_INPUT"', '"PLANNER_RESPONSE"', "workspaceUris"],
};

async function eachRow(path: string, markers: readonly string[], onRow: (row: Json) => void): Promise<void> {
  const wanted = markers.map((m) => Buffer.from(m));
  const handle = await open(path, READ_FLAGS);
  try {
    let parts: Buffer[] = [];
    let length = 0;
    const flush = (): void => {
      if (length > 0 && length <= MAX_LINE_BYTES) {
        const line = parts.length === 1 ? parts[0]! : Buffer.concat(parts);
        if (wanted.some((m) => line.includes(m))) {
          try {
            const row = obj(JSON.parse(line.toString("utf8")));
            if (row) onRow(row);
          } catch {
            // A line still being written.
          }
        }
      }
      parts = [];
      length = 0;
    };
    const add = (part: Buffer): void => {
      length += part.length;
      if (length <= MAX_LINE_BYTES) parts.push(part);
      else parts = [];
    };
    for (;;) {
      const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafe(CHUNK_BYTES), 0, CHUNK_BYTES);
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      let from = 0;
      for (let nl = chunk.indexOf(10); nl !== -1; nl = chunk.indexOf(10, from)) {
        add(chunk.subarray(from, nl));
        flush();
        from = nl + 1;
      }
      if (from < chunk.length) add(chunk.subarray(from));
    }
    flush();
  } finally {
    await handle.close();
  }
}

/** Plain text: logs are untrusted, so control and text-direction characters go. */
const plainText = (raw: string): string =>
  raw
    .slice(0, MAX_TEXT)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "");

/** Commands that steer the agent's own interface say nothing about the work. */
const INTERFACE_COMMANDS = /^\/(?:clear|compact|config|context|cost|effort|exit|fast|help|login|logout|mcp|model|permissions|resume|status|usage)\b/;
const REQUEST_MARK = /^## My request(?: for Codex)?:[ \t]*/m;

/** What a person typed in a message, without what their agent added around it. */
export function typedText(raw: string): string {
  let text = plainText(raw);
  const command = inside(text, "command-name");
  if (command !== null) {
    text = `${command.trim()} ${inside(text, "command-args") ?? ""}`.trim();
    return INTERFACE_COMMANDS.test(text) ? "" : text;
  }
  text = dropWrappers(text.replace(/<\/?pasted_content\b[^>]*>/g, "").replace(/<\/?image\b[^>]*>/g, ""))
    .replace(/\[(?:Image|Request interrupted)[^\]\n]*\]/g, "")
    .trim();
  const mark = REQUEST_MARK.exec(text);
  if (mark) {
    const request = text.slice(mark.index + mark[0].length).trim();
    if (request !== "") return request;
    const files = [...text.slice(0, mark.index).matchAll(/^## (.+?)(?::\s*\/.*)?$/gm)].map((m) => m[1]!);
    return files.length > 0 ? `(sent only an attachment: ${files.join("; ").slice(0, 200)})` : "";
  }
  return AGENT_PREAMBLE.test(text) ? "" : text;
}

/** Antigravity logs some arguments as JSON strings within the JSON. */
function unquoted(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if (!v.startsWith('"')) return str(v);
  try {
    return str(JSON.parse(v));
  } catch {
    return v;
  }
}

const commandText = (v: unknown): string | null => (Array.isArray(v) ? v.filter((p) => typeof p === "string").join(" ") : str(v));

function claudeRow(rec: SessionRecord, d: Json, session: string, isSubagent: boolean): void {
  if (d["type"] !== "user" && d["type"] !== "assistant") return;
  if (d["isSidechain"] === true && !isSubagent) return;
  if (!isSubagent && typeof d["sessionId"] === "string" && d["sessionId"] !== session) return;
  const ts = Date.parse(String(d["timestamp"]));
  const message = obj(d["message"]);
  if (!Number.isFinite(ts) || !message) return;
  const cwd = str(d["cwd"]);
  if (cwd) rec.folders.push(cwd);
  const text = messageText(message["content"]);
  if (d["type"] === "user") {
    if (!text) return;
    if (d["isCompactSummary"] === true) {
      rec.summary = { ts, text: plainText(text) };
      return;
    }
    const origin = str(obj(d["origin"])?.["kind"]);
    if (d["isMeta"] === true || (origin !== null && origin !== "human")) return;
    const ran = inside(text, "bash-input");
    if (ran !== null) rec.events.push({ ts, kind: "ran", text: plainText(ran).trim() });
    else rec.events.push({ ts, kind: "ask", text: typedText(text) });
    return;
  }
  const usage = obj(message["usage"]);
  rec.contextTokens = num(usage?.["input_tokens"]) + num(usage?.["cache_read_input_tokens"]) + num(usage?.["cache_creation_input_tokens"]) || rec.contextTokens;
  if (text) rec.events.push({ ts, kind: "reply", text: plainText(text) });
  for (const item of Array.isArray(message["content"]) ? message["content"] : []) {
    const block = obj(item);
    const input = obj(block?.["input"]);
    if (block?.["type"] !== "tool_use" || !input) continue;
    const file = str(input["file_path"]) ?? str(input["notebook_path"]);
    if (file && /^(?:Write|Edit|MultiEdit|NotebookEdit)$/.test(String(block["name"]))) rec.edited.set(file, ts);
    const command = str(input["command"]);
    if (command) rec.commands.push(command);
  }
}

function codexRow(rec: SessionRecord, d: Json): void {
  const p = obj(d["payload"]);
  const ts = Date.parse(String(d["timestamp"]));
  if (!p || !Number.isFinite(ts)) return;
  if (d["type"] === "turn_context") {
    const cwd = str(p["cwd"]);
    if (cwd) rec.folders.push(cwd);
    return;
  }
  if (d["type"] === "token_usage_record") {
    rec.contextTokens = num(obj(p["usage"])?.["input_tokens"]) || rec.contextTokens;
    return;
  }
  if (p["type"] === "message" && d["type"] === "response_item") {
    if (p["role"] !== "user" && p["role"] !== "assistant") return;
    const text = messageText(p["content"]);
    if (text) rec.events.push(p["role"] === "user" ? { ts, kind: "ask", text: typedText(text) } : { ts, kind: "reply", text: plainText(text) });
  } else if (p["type"] === "task_complete") {
    const text = str(p["last_agent_message"]);
    if (text) rec.events.push({ ts, kind: "reply", text: plainText(text) });
  } else if (p["type"] === "token_count") {
    rec.contextTokens = num(obj(obj(p["info"])?.["last_token_usage"])?.["input_tokens"]) || rec.contextTokens;
  } else {
    // Newer logs wrap what happened in an item; older ones have an event for each kind.
    const item = p["type"] === "item_completed" ? obj(p["item"]) : p;
    for (const file of Object.keys(obj(item?.["changes"]) ?? {})) rec.edited.set(file, ts);
    const command = commandText(item?.["command"]);
    if (command) rec.commands.push(command);
  }
}

function antigravityRow(rec: SessionRecord, d: Json): void {
  const ts = Date.parse(String(d["created_at"]));
  if (!Number.isFinite(ts)) return;
  const content = str(d["content"]);
  const workspace = content && /"workspaceUris"\s*:\s*\[\s*"file:\/\/([^"]+)"/.exec(content)?.[1];
  if (workspace) {
    try {
      rec.folders.push(decodeURIComponent(workspace).replace(/^\/(?=[A-Za-z]:\/)/, ""));
    } catch {
      // Not a URI after all.
    }
  }
  if (d["type"] === "USER_INPUT" && content) {
    rec.events.push({ ts, kind: "ask", text: typedText(inside(content, "USER_REQUEST") ?? content) });
  } else if (d["type"] === "PLANNER_RESPONSE") {
    rec.contextTokens = num(d["input_tokens"]) + num(d["cache_read_tokens"]) || rec.contextTokens;
    if (content) rec.events.push({ ts, kind: "reply", text: plainText(content) });
    for (const call of Array.isArray(d["tool_calls"]) ? d["tool_calls"] : []) {
      const args = obj(obj(call)?.["args"]);
      if (!args) continue;
      const file = unquoted(args["Path"]) ?? unquoted(args["TargetFile"]);
      if (file && /write|edit|replace/.test(String(obj(call)?.["name"]))) rec.edited.set(file, ts);
      const command = unquoted(args["CommandLine"]);
      if (command) rec.commands.push(command);
    }
  }
}

async function readSession(tool: Tool, session: string, paths: readonly string[]): Promise<SessionRecord> {
  const rec: SessionRecord = { events: [], edited: new Map(), commands: [], folders: [], summary: null, contextTokens: 0 };
  for (const path of paths) {
    const isSubagent = path.includes(`${sep}subagents${sep}`);
    await eachRow(path, MARKERS[tool], (d) => (tool === "claude" ? claudeRow(rec, d, session, isSubagent) : tool === "codex" ? codexRow(rec, d) : antigravityRow(rec, d)));
  }
  // A resumed session can be in two files, so put the messages back in order.
  rec.events = rec.events.filter((e) => e.text !== "").sort((a, b) => a.ts - b.ts);
  return rec;
}

// ---- turns -----------------------------------------------------------------------------------------------------------

interface Turn {
  ask: string;
  at: number;
  /** The agent's last words on it. */
  end: string;
  /** Commands the person ran themselves afterwards. */
  ran: string[];
}

function turnsOf(events: readonly LogEvent[]): Turn[] {
  const turns: Turn[] = [];
  for (const { ts, kind, text } of events) {
    const last = turns.at(-1);
    if (kind === "ask") {
      // Sent twice, as after a dropped connection.
      if (last && last.ask === text && last.end === "") continue;
      turns.push({ ask: text, at: ts, end: "", ran: [] });
    } else if (kind === "ran") last?.ran.push(text);
    // What the agent says after a command the person ran is about that command.
    else if (last && last.ran.length === 0) last.end = text;
  }
  return turns;
}

// ---- files and version control ---------------------------------------------------------------------------------------

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|py|css|scss|html|md|mdx|vue|svelte|swift|kt|java|rs|go|rb|php|cs|c|h|cc|cpp|hpp|sh|sql|rego|toml)$/i;
const SOURCE_PATHS_IN_COMMAND = /(?:[\w@.~+-]*\/)*[\w@.+-]+\.[a-z]{1,6}\b/gi;
/** Folders of generated or copied files. */
const NOT_SOURCE = /^(?:node_modules|\.git|dist|build|out|target|\.next|__pycache__|\.claude|\.gemini|data|public|vendor|\.?venv|scratch\w*|tmp|.*backups?.*)$/i;
const MAX_PATHS_CHECKED = 4_000;
const MAX_FOLDERS_LISTED = 300;

/** The deepest folder holding all of these, or null when they share none deeper than a home folder. */
function commonFolder(folders: readonly string[]): string | null {
  if (folders.length === 0) return null;
  let shared = folders[0]!.split(/[\\/]/);
  for (const f of folders) {
    const parts = f.split(/[\\/]/);
    let i = 0;
    while (i < shared.length && i < parts.length && shared[i] === parts[i]) i++;
    shared = shared.slice(0, i);
  }
  return shared.length > 3 ? shared.join(sep) : null;
}

function mostCommon(values: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

const isInside = (root: string, path: string): boolean => {
  const r = relative(root, path);
  return r !== "" && !r.startsWith("..") && !isAbsolute(r);
};

/**
 * The source files a session changed, latest first: those its edit tools wrote, and those its commands name that
 * changed on disk while it ran, since agents write many files from the shell.
 */
async function changedFiles(rec: SessionRecord, root: string): Promise<{ path: string; ts: number }[]> {
  const changed = new Map<string, number>();
  for (const [path, ts] of rec.edited) {
    const full = resolve(root, path);
    changed.set(full, Math.max(ts, changed.get(full) ?? 0));
  }
  const from = rec.events[0]!.ts;
  const to = rec.events.at(-1)!.ts + 60_000;
  const named = new Set<string>();
  // An agent's shell stays in the folder it last moved to, which the log gives for each message.
  const bases = [...new Set([root, ...rec.folders])].slice(0, 12);
  for (const command of rec.commands) {
    const folders = [...bases];
    for (const m of command.matchAll(/\bcd\s+["']?([^\s"';&|]+)/g)) folders.push(resolve(folders.at(-1)!, m[1]!.replace(/^~(?=\/|$)/, homedir())));
    for (const [path] of command.matchAll(SOURCE_PATHS_IN_COMMAND)) {
      if (!SOURCE_FILE.test(path)) continue;
      for (const folder of folders) if (named.size < MAX_PATHS_CHECKED) named.add(resolve(folder, path));
    }
  }
  const check = (paths: Iterable<string>): Promise<unknown> =>
    Promise.all(
      [...paths].map(async (path) => {
        if (changed.has(path) || !isInside(root, path)) return;
        const info = await lstat(path).catch(() => null);
        if (info?.isFile() && info.mtimeMs >= from && info.mtimeMs <= to) changed.set(path, info.mtimeMs);
      }),
    );
  await check(named);
  // A path built from shell variables can't be followed, so look for the same file names beside what was found, and one
  // folder down.
  const fileNames = new Set([...named].map((path) => basename(path)));
  const nearby = new Set([...changed.keys()].filter((path) => isInside(root, path)).map((path) => dirname(path)));
  const beside = new Set<string>();
  let listings = 0;
  const list = async (folder: string, deeper: boolean): Promise<void> => {
    if (++listings > MAX_FOLDERS_LISTED) return;
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const path = join(folder, entry.name);
      if (entry.isFile() && fileNames.has(entry.name) && beside.size < MAX_PATHS_CHECKED) beside.add(path);
      else if (deeper && entry.isDirectory() && !NOT_SOURCE.test(entry.name) && !nearby.has(path)) await list(path, false);
    }
  };
  for (const folder of nearby) await list(folder, true);
  await check(beside);
  return [...changed]
    .map(([path, ts]) => ({ path, ts }))
    .filter(({ path }) => SOURCE_FILE.test(path) && isInside(root, path) && !relative(root, path).split(/[\\/]/).slice(0, -1).some((d) => NOT_SOURCE.test(d)))
    .sort((a, b) => b.ts - a.ts || a.path.localeCompare(b.path));
}

/** Up to the last `max` bytes of a plain file, or null. */
async function tail(path: string, max = 64 << 10): Promise<string | null> {
  try {
    const handle = await open(path, READ_FLAGS);
    try {
      const info = await handle.stat();
      if (!info.isFile()) return null;
      const length = Math.min(info.size, max);
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, info.size - length);
      return buffer.toString("utf8", 0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

interface GitState {
  top: string;
  branch: string | null;
  commit: string | null;
  others: string[];
}

/**
 * The repository a folder is in, from git's own files. Running git instead could run programs a repository's settings
 * name, and this only ever reads.
 */
export async function gitState(folder: string): Promise<GitState | null> {
  for (let dir = folder; ; dir = dirname(dir)) {
    const dot = join(dir, ".git");
    const info = await lstat(dot).catch(() => null);
    if (info) {
      let gitDir = dot;
      if (info.isFile()) {
        const pointer = /^gitdir:\s*(.+)$/m.exec((await tail(dot)) ?? "")?.[1];
        if (!pointer) return null;
        gitDir = resolve(dir, pointer.trim());
      }
      const head = (await tail(join(gitDir, "HEAD")))?.trim();
      if (!head) return null;
      // A linked worktree keeps its branches in the main one.
      const shared = resolve(gitDir, (await tail(join(gitDir, "commondir")))?.trim() || ".");
      const branch = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1] ?? null;
      const latest = (await tail(branch ? join(shared, "logs", "refs", "heads", branch) : join(gitDir, "logs", "HEAD")))?.trim().split("\n").at(-1);
      const entry = /^\S+ ([0-9a-f]{7})[0-9a-f]* [^\t]*(?:\t(.*))?$/.exec(latest ?? "");
      const subject = /^commit(?: \([^)]*\))?: (.+)$/.exec(entry?.[2] ?? "")?.[1];
      const names = new Set<string>();
      const walk = async (at: string, prefix: string, depth: number): Promise<void> => {
        for (const e of await readdir(at, { withFileTypes: true }).catch(() => [])) {
          if (names.size > 200) return;
          if (e.isDirectory() && depth < 6) await walk(join(at, e.name), `${prefix}${e.name}/`, depth + 1);
          else if (e.isFile()) names.add(prefix + e.name);
        }
      };
      await walk(join(shared, "refs", "heads"), "", 0);
      for (const m of ((await tail(join(shared, "packed-refs"), 1 << 20)) ?? "").matchAll(/^[0-9a-f]+ refs\/heads\/(.+)$/gm)) names.add(m[1]!);
      return {
        top: dir,
        branch,
        commit: entry ? `${entry[1]}${subject ? ` "${subject.slice(0, 120)}"` : ""}` : branch ? null : head.slice(0, 7),
        others: [...names].filter((n) => n !== branch).sort(),
      };
    }
    if (dirname(dir) === dir) return null;
  }
}

// ---- writing it ------------------------------------------------------------------------------------------------------

const MAX_FINAL_REPLY = 9_000;
/** Messages shown with how they ended, before the latest. Older ones are a line each, and beyond that only counted. */
const RECENT_TURNS = 9;
const OLDER_TURNS = 25;
const FENCED_SHELL = /```(?:bash|sh|shell|zsh)[^\S\n]*\n([\s\S]*?)```/g;

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

/** A list of the first `max`, in backticks. */
function listed(items: readonly string[], max: number): string {
  if (items.length === 0) return "none";
  return items.slice(0, max).map((i) => `\`${i.replaceAll("`", "'")}\``).join(", ") + (items.length > max ? ` and ${items.length - max} more` : "");
}

/** The brief for a session, or null when nobody wrote a message in it. `paths` are the session's log files, oldest first. */
export async function resumeBrief(tool: Tool, session: string, paths: readonly string[], options: { title?: string | null; home?: string } = {}): Promise<string | null> {
  const home = options.home ?? homedir();
  const rec = await readSession(tool, session, paths);
  // Hidden before anything is cut to length, so no half of a password is left at a cut.
  const hide = secretHider([...rec.events.map((e) => e.text), rec.summary?.text ?? "", ...rec.commands]);
  const events = rec.events.map((e) => ({ ...e, text: hide(e.text) }));
  const turns = turnsOf(events);
  const latest = turns.at(-1);
  if (!latest) return null;

  const short = (path: string): string => (path === home || isInside(home, path) ? `~${path.slice(home.length)}` : path);
  const folders = [...new Set(rec.folders)];
  const edited = [...rec.edited.keys()].filter((f) => isAbsolute(f) && !/[\\/]\./.test(f)).map((f) => dirname(f));
  const root = commonFolder(folders) ?? mostCommon(rec.folders) ?? commonFolder(edited) ?? mostCommon(edited);
  const rel = (path: string): string => (root && isInside(root, path) ? relative(root, path) : short(path));

  /** A reply with its links to local files written as paths, since the page they opened in is gone. */
  const tidy = (text: string): string =>
    text
      .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, "")
      .replace(/\[([^\]\n]*)\]\((?:file:\/\/)?(\/[^)#\n]+)(?:#[^)\n]*)?\)/g, (_, label: string, target: string) => {
        const path = target.replaceAll("%20", " ");
        const name = label.replace(/^[*` ]+|[*` ]+$/g, "");
        return name === "" || name === basename(path) ? `\`${rel(path)}\`` : `${name} (\`${rel(path)}\`)`;
      })
      .replaceAll(home + sep, `~${sep}`)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  /** On one line, without tables, code blocks or markup. */
  const flat = (text: string): string =>
    tidy(text)
      .replace(/```[\s\S]*?(?:```|$)/g, "")
      .replace(/^\s*\|.*$|^---+$/gm, "")
      .replace(/^[#>\s]+(?=\s)|\*\*|`/gm, "")
      .replace(/(^|[\s(])\*(?=\S)([^*\n]+)\*/g, "$1$2")
      .replace(/\s+/g, " ")
      .trim();
  const cut = (text: string, max: number): string => {
    const line = flat(text);
    if (line.length <= max) return line;
    const start = line.slice(0, max);
    const end = Math.max(...[". ", "? ", "! "].map((s) => start.lastIndexOf(s)));
    return end > max * 0.45 ? start.slice(0, end + 1) : `${start.slice(0, Math.max(start.lastIndexOf(" "), 1))}…`;
  };
  const lastQuestion = (text: string): string | null => {
    const sentences = text.replace(/```[\s\S]*?(?:```|$)/g, "").split("\n").flatMap((line) => flat(line).split(/(?<=[.!?])\s+/));
    const question = sentences.filter((s) => s.endsWith("?")).at(-1);
    // What is being asked is at the end.
    return question === undefined ? null : question.length > 300 ? `…${question.slice(-300)}` : question;
  };
  /** A message in quotes. A bare "yes" means nothing without the question before it. */
  const quoted = (i: number, max: number): string => {
    const text = cut(turns[i]!.ask, max);
    const question = i > 0 && text.split(" ").length <= 5 ? lastQuestion(turns[i - 1]!.end) : null;
    return `"${text}"${question ? ` (answering: "${question}")` : ""}`;
  };
  const outcome = (text: string): string => {
    const start = cut(text, 260);
    const closing = flat(text).length > 1500 ? cut(tidy(text).split("\n\n").filter((p) => flat(p) !== "").at(-1) ?? "", 220) : "";
    return start + (closing !== "" && !start.includes(closing) ? ` […] ${closing}` : "");
  };
  const ranLines = (commands: readonly string[], last: number): string => listed(commands.slice(-last).map((c) => c.replaceAll(home + sep, `~${sep}`).slice(0, 300)), last);
  const exists = async (path: string): Promise<boolean> => (await lstat(path.replace(/^~/, home)).catch(() => null)) !== null;
  /** The commands a reply gave, one per line, leaving out those that name something no longer on disk. */
  const commandsIn = async (text: string): Promise<string[]> => {
    const out: string[] = [];
    for (const [, block] of text.matchAll(FENCED_SHELL)) {
      for (const raw of block!.replace(/\\\n\s*/g, " ").split("\n")) {
        const line = raw.trim().replaceAll(home + sep, `~${sep}`);
        if (line === "" || line.startsWith("#") || line.length > 300 || line.includes("`")) continue;
        const named = [...line.matchAll(/(?:^|[\s"'=])(~\/(?:\\ |[^\s;&|"'])+)/g)].map((m) => m[1]!.replaceAll("\\ ", " "));
        if ((await Promise.all(named.map(exists))).every(Boolean)) out.push(line);
      }
    }
    return [...new Set(out)];
  };

  const files = root ? await changedFiles(rec, root) : [];
  const late = files.filter((f) => f.ts >= latest.at);
  const early = files.filter((f) => f.ts < latest.at);
  const area = root && late.length > 1 ? commonFolder(late.map((f) => dirname(f.path))) : null;
  const name = root ? basename(root) + (area && isInside(root, area) ? ` / ${relative(root, area)}` : "") : TOOL_NAMES[tool];

  const lines = [`# Resume brief: ${name}`, ""];
  const facts = [
    root ? `Folder: \`${short(root)}\`` : null,
    `${TOOL_NAMES[tool]} session, last active ${new Date(events.at(-1)!.ts).toISOString().slice(0, 16).replace("T", " ")} UTC`,
    rec.contextTokens > 0 ? `the old thread holds about ${Math.max(1, Math.round(rec.contextTokens / 1000))}k tokens` : null,
  ];
  lines.push(facts.filter((f) => f !== null).join(" · "));
  if (options.title) lines.push(`The session is named "${hide(options.title)}". The work may have moved on since it was named.`);

  lines.push("", "## The latest request", "", `> ${quoted(turns.length - 1, 1_500)}`, "", "## Where it stopped", "");
  const final = tidy(latest.end);
  if (final === "") lines.push("The agent's log has no reply to it.");
  else if (final.length <= MAX_FINAL_REPLY) lines.push(final);
  else {
    const start = final.slice(0, 6_000);
    const end = final.slice(-2_500);
    lines.push(start.slice(0, Math.max(start.lastIndexOf("\n"), 5_000)), "", "[… middle left out …]", "", end.slice(end.indexOf("\n") + 1));
  }
  if (latest.ran.length > 0) lines.push("", `The user then ran ${ranLines(latest.ran, 3)}.`);

  lines.push("", "## Version control now", "");
  if (root) {
    const repos = new Map<string, GitState>();
    for (const dir of new Set([root, ...files.slice(0, 200).map((f) => dirname(f.path))])) {
      if (repos.size >= 2) break;
      const state = await gitState(dir);
      if (state) repos.set(state.top, state);
    }
    for (const g of repos.values()) {
      const where = g.top === root ? "The folder" : `\`${rel(g.top)}\``;
      lines.push(
        `${where} is ${g.top !== root && !isInside(root, g.top) ? "the" : "a"} git repository, ${g.branch ? `on \`${g.branch}\`` : "on no branch"}${g.commit ? `, last commit ${hide(g.commit)}` : ""}.` +
          `${g.others.length > 0 ? ` Other branches: ${listed(g.others, 8)}.` : ""} Run \`git status\` there to see uncommitted changes.`,
      );
    }
    if (repos.size === 0) lines.push((await exists(root)) ? "No git repository here, so git can't undo an edit." : "The folder is no longer there.");
  } else lines.push("The log doesn't say which folder it worked in.");

  if (rec.summary) {
    const facts = summaryFacts(tidy(hide(rec.summary.text)));
    if (facts !== "") lines.push("", `## From the agent's own summary (${new Date(rec.summary.ts).toISOString().slice(0, 10)})`, "", facts);
  }

  if (turns.length > 1) {
    lines.push(
      "",
      "## How it got here",
      "",
      "The user's messages in order, with how recent ones ended. Each was true at that point. A later message may have replaced or undone it, including any command it gave.",
      "",
    );
    const before = turns.length - 1;
    const firstShown = Math.max(1, before - RECENT_TURNS - OLDER_TURNS);
    for (let i = 0; i < before; i++) {
      if (i > 0 && i < firstShown) continue;
      const recent = i >= before - RECENT_TURNS;
      const turn = turns[i]!;
      let line = `${i + 1}. ${quoted(i, i === 0 ? 450 : recent ? 380 : 130)}`;
      if (recent) {
        line += ` → ${outcome(turn.end) || "no reply logged"}`;
        const commands = await commandsIn(turn.end);
        if (commands.length > 0) line += ` Commands it gave then: ${listed(commands, 4)}.`;
        if (turn.ran.length > 0) line += ` The user then ran ${ranLines(turn.ran, 2)}.`;
      }
      lines.push(line);
      if (i === 0 && firstShown > 1) lines.push(`   (${plural(firstShown - 1, "message")} left out here)`);
    }
  }

  lines.push("", "## Source files changed", "");
  lines.push(`For the latest request: ${listed(late.map((f) => rel(f.path)), 16)}.`);
  if (turns.length > 1) lines.push("", `Earlier: ${listed(early.map((f) => rel(f.path)), 14)}.`);
  lines.push("", `Full log, if something is missing here: ${paths.map((p) => `\`${short(p)}\``).join(", ")}`);
  return `${lines.join("\n")}\n`;
}

/** The parts of a compaction summary that hold findings: problems, checks, decisions. The latest are kept when it is long. */
function summaryFacts(text: string): string {
  const kept: string[] = [];
  let wanted = false;
  for (const line of text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").split("\n")) {
    const heading = /^(?:#+\s*)?(?:\d+\.\s+)?(?:\*\*)?([A-Z][^\n:*]{2,60}?)(?:\*\*)?:?\s*$/.exec(line);
    if (heading) wanted = /problem|check|result|error|fix|decision|constraint/i.test(heading[1]!);
    // Notices an agent's own app slipped into the session aren't findings.
    else if (wanted && line.trim() !== "" && !/system (?:instruction|reminder)|verbatim/i.test(line)) kept.push(line.length > 500 ? `${line.slice(0, 499)}…` : line);
  }
  let room = 2_600;
  const out: string[] = [];
  for (const line of kept.reverse()) {
    room -= line.length + 1;
    if (room < 0) break;
    out.unshift(line);
  }
  return out.join("\n");
}

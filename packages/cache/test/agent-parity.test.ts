import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractCodexFileOp } from "../src/diagnostics/payload-bloat.ts";
import { formatUsage, loadUsage, summarizeUsage, UsageReader, type LogSources, type UsageLog } from "../src/usage.ts";

// Hand-written records. Their fields follow the shapes Codex Desktop 0.178 and Antigravity write; the values are made up.
// Codex's git, thread_spawn, FileChange and older shell records follow its format but weren't in the logs looked at.

const SEC = 1000;
const MIN = 60 * SEC;
const NOW = new Date();
NOW.setHours(12, 0, 0, 0);
const START = NOW.getTime() - 60 * MIN;
const at = (ms: number): string => new Date(START + ms).toISOString();
const lines = (...rows: (object | string)[]): string => rows.map((r) => `${typeof r === "string" ? r : JSON.stringify(r)}\n`).join("");

let root: string;
let sources: LogSources;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "inferencache-parity-"));
  sources = {
    claude: [join(root, "claude")],
    codex: [join(root, "codex")],
    antigravity: [join(root, "brain")],
    claudeConfig: [],
  };
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function put(path: string, text: string): Promise<string> {
  const full = join(root, path);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, text);
  return full;
}
const read = (): Promise<UsageLog> => new UsageReader(sources).read(NOW.getTime());
const health = (log: UsageLog) => summarizeUsage(log, { now: NOW }).parseHealth!;

const cx = {
  meta: (extra: object = {}) => ({ timestamp: at(0), type: "session_meta", payload: { id: "main", cwd: "/repo", source: "vscode", ...extra } }),
  model: { timestamp: at(0), type: "turn_context", payload: { model: "gpt-5.4", cwd: "/repo" } },
  started: (ms: number) => ({ timestamp: at(ms), type: "event_msg", payload: { type: "task_started" } }),
  call: (ms: number, id: string, name = "exec", input = "await run()") => ({ timestamp: at(ms), type: "response_item", payload: { type: "custom_tool_call", call_id: id, name, input } }),
  output: (ms: number, id: string, output: unknown) => ({ timestamp: at(ms), type: "response_item", payload: { type: "custom_tool_call_output", call_id: id, output } }),
  tokens: (ms: number, id: string, usage: object = { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 50 }) => ({
    timestamp: at(ms), type: "token_usage_record", payload: { response_id: id, usage },
  }),
  command: (ms: number, id: string, script: string, exit = 0, out = "ok") => ({
    timestamp: at(ms),
    type: "event_msg",
    payload: { type: "item_completed", item: { type: "CommandExecution", id, command: ["/bin/zsh", "-lc", script], cwd: "/repo", status: exit === 0 ? "completed" : "failed", aggregated_output: out, exit_code: exit } },
  }),
};

describe("Codex parity", () => {
  it("reads outputs, files, errors and waiting from the desktop app's wrapped commands", async () => {
    await put("codex/rollout.jsonl", lines(
      cx.meta({ git: { branch: "feature/x" } }),
      cx.model,
      cx.started(0),
      cx.call(8 * SEC, "c1"),
      cx.tokens(10 * SEC, "r1"),
      cx.command(12 * SEC, "i1", "pwd; cat src/app.ts && sed -n '1,20p' src/b.ts"),
      cx.command(13 * SEC, "i2", "npm test", 1, "1 failed"),
      cx.output(14 * SEC, "c1", [{ type: "input_text", text: "Script completed\nWall time 3.5 seconds\nOutput:\n" }, { type: "input_image", image_url: "data:image/png;base64,AAAA" }]),
      cx.tokens(20 * SEC, "r2"),
      cx.tokens(20 * SEC, "r2"),
    ));
    const log = await read();
    expect(log.events).toHaveLength(2);
    const [a, b] = log.events;
    expect(a).toMatchObject({ gitBranch: "feature/x", tools: ["exec"], thinkingMs: 10 * SEC, toolExecMs: 3500 });
    expect(a!.fileTouches).toEqual([{ path: "/repo/src/app.ts", op: "read" }, { path: "/repo/src/b.ts", op: "read" }]);
    // The failure lands on the turn that had to deal with it, once, though the script around it "completed".
    expect(a!.errorTools).toBeUndefined();
    expect(b).toMatchObject({ thinkingMs: 6 * SEC, errorTools: [{ name: "exec" }] });
    expect(b!.errorTools).toHaveLength(1);
    expect(log.payloads!.outputs).toEqual([expect.objectContaining({ tool: "codex", toolName: "exec", turnKey: "r1", mediaCount: 1, bytes: 47 })]);
    expect(log.payloads!.fileAccesses.map((f) => [f.path, f.isWholeFile])).toEqual([["/repo/src/app.ts", true], ["/repo/src/b.ts", false]]);
    expect(summarizeUsage(log, { now: NOW }).insights.byBranch).toMatchObject([{ branch: "feature/x", events: 2, tools: ["codex"] }]);
  });

  it("doesn't count deliberate stops, empty searches, or time away as errors or waiting", async () => {
    await put("codex/rollout.jsonl", lines(
      cx.meta(), cx.model, cx.started(0),
      cx.call(1 * SEC, "c1"),
      cx.tokens(2 * SEC, "r1"),
      cx.command(3 * SEC, "i1", "npm run dev", 143, "ready"),
      cx.command(4 * SEC, "i2", "grep -r nothing src", 1, ""),
      cx.output(5 * SEC, "c1", [{ type: "input_text", text: "Script completed" }]),
      cx.tokens(30 * MIN, "r2"),
    ));
    const [, second] = (await read()).events;
    expect(second!.errorTools).toBeUndefined();
    expect(second!.thinkingMs).toBeUndefined();
  });

  it("links subagents to their parent, and keeps a forked log under its own id", async () => {
    await put("codex/a.jsonl", lines(
      cx.meta({ id: "child", source: { subagent: { other: "guardian" } }, parent_thread_id: "main" }),
      cx.meta({ id: "main" }),
      cx.model, cx.tokens(SEC, "r1"),
    ));
    await put("codex/b.jsonl", lines(
      cx.meta({ id: "child-2", source: { subagent: { thread_spawn: { parent_thread_id: "main", depth: 1 } } } }),
      cx.model, cx.tokens(2 * SEC, "r2"),
    ));
    await put("codex/c.jsonl", lines(cx.meta(), cx.model, cx.tokens(3 * SEC, "r3")));
    const log = await read();
    expect(log.events.map((e) => [e.session, e.isSubagent, e.parentSession])).toEqual([
      ["child", true, "main"],
      ["child-2", true, "main"],
      ["main", undefined, undefined],
    ]);
  });

  it("reads older logs: shell calls, wrapped outputs and running totals", async () => {
    const total = (ms: number, n: number) => ({ timestamp: at(ms), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: n, output_tokens: 10, total_tokens: n + 10 } } } });
    await put("codex/old.jsonl", lines(
      cx.meta(), cx.model,
      { timestamp: at(SEC), type: "response_item", payload: { type: "function_call", call_id: "c1", name: "shell", arguments: JSON.stringify({ command: ["bash", "-lc", "cat a.ts"] }) } },
      { timestamp: at(3 * SEC), type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: JSON.stringify({ output: "no such file", metadata: { exit_code: 1, duration_seconds: 1.2 } }) } },
      total(4 * SEC, 100),
      total(8 * SEC, 300),
    ));
    const log = await read();
    expect(log.events).toHaveLength(2);
    expect(log.events[0]).toMatchObject({ toolExecMs: 1200, fileTouches: [{ path: "/repo/a.ts", op: "read" }], errorTools: [{ name: "shell" }] });
    expect(log.payloads!.outputs[0]).toMatchObject({ toolName: "shell", turnKey: log.events[0]!.turnKey });
  });

  it("counts a patch once when the log has both the call and the change it made", async () => {
    await put("codex/rollout.jsonl", lines(
      cx.meta(), cx.model,
      cx.call(SEC, "c1", "apply_patch", "*** Begin Patch\n*** Update File: src/a.ts\n*** End Patch"),
      cx.tokens(2 * SEC, "r1"),
      { timestamp: at(3 * SEC), type: "event_msg", payload: { type: "item_completed", item: { type: "FileChange", id: "f1", changes: { "/repo/src/a.ts": { type: "update" } }, status: "completed" } } },
    ));
    expect((await read()).events[0]!.fileTouches).toEqual([{ path: "/repo/src/a.ts", op: "write" }]);
  });

  it("only takes file reads it can follow from a script", () => {
    const paths = (command: string): string[] => extractCodexFileOp("shell", { command }, "/repo").ops.map((o) => o.path);
    expect(paths("ls; cat 'a b.ts'\nhead -5 c.ts")).toEqual(["/repo/a b.ts", "/repo/c.ts"]);
    expect(paths("cat a.ts; cd sub && cat b.ts")).toEqual(["/repo/a.ts"]);
    expect(paths("echo 'x; cat secret.ts'")).toEqual([]);
    expect(paths("cat > out.ts <<'EOF'\ncat a.ts\nEOF")).toEqual([]);
    expect(paths("ls; cat $FILE; cat .env")).toEqual([]);
  });
});

it("marks re-read cost that error recovery counts too, so the two can be added without counting it twice", () => {
  const base = { tool: "claude" as const, model: "claude-opus-5-5", session: "s", project: null };
  const warm = { input: 1000, output: 10, cacheRead: 100_000, cacheWrite5m: 0, cacheWrite1h: 0 };
  const cold = { input: 101_000, output: 10, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
  const turn = (ms: number, usage: typeof warm, failed = false) => ({
    ...base, ts: START + ms, usage, valueUsd: 1, ...(failed ? { errorTools: [{ name: "Bash", category: "other" as const }] } : {}),
  });
  const tools = { claude: 1, codex: 0, antigravity: 0 };
  const log: UsageLog = {
    events: [turn(0, warm), turn(MIN, cold, true), turn(2 * MIN, warm), turn(3 * MIN, cold)],
    codexLimits: null, files: tools, sources, found: { claude: true, codex: false, antigravity: false }, dirs: { claude: [], codex: [], antigravity: [] },
  };
  const data = summarizeUsage(log, { now: NOW });
  const health = data.insights.cacheHealth[0]!;
  expect(health.breaks).toBe(2);
  expect(health.breakCostInRecoveryUsd).toBeGreaterThan(0);
  expect(health.breakCostInRecoveryUsd).toBeCloseTo(health.breakCostUsd / 2);

  // The timeline spreads the same total: the failed turn whole, and the other break's extra cost.
  const slices = data.timeline.activity.flatMap((b) => (b.tools.claude ? [b.tools.claude] : []));
  const total = (pick: (s: (typeof slices)[number]) => number): number => slices.reduce((a, x) => a + pick(x), 0);
  const recovery = data.insights.errorClusters.byTool[0]!.recoveryUsd;
  expect(total((x) => x.valueUsd)).toBe(4);
  expect(total((x) => x.breaks)).toBe(2);
  expect(total((x) => x.errorTurns)).toBe(1);
  expect(total((x) => x.wasteUsd)).toBeCloseTo(health.breakCostUsd + recovery - health.breakCostInRecoveryUsd);
  expect(total((x) => x.cachedTokens) / total((x) => x.promptTokens)).toBeCloseTo(health.hitRate);
});

describe("Antigravity parity", () => {
  const turn = (step: number, ms: number, input: number, calls: object[] = []) => ({ step_index: step, type: "PLANNER_RESPONSE", status: "DONE", created_at: at(ms), model: "gemini-4-neon-high", input_tokens: input, cache_read_tokens: 0, output_tokens: 10, tool_calls: calls });
  const result = (step: number, ms: number, extra: object = {}) => ({ step_index: step, type: "GENERIC", status: "DONE", created_at: at(ms), content: "fine", ...extra });

  it("counts a failed step once, under the tool that failed", async () => {
    const failed = { status: "ERROR", error: "no edits were applied; target content not found", content: "Encountered error in step execution" };
    await put("brain/c1/.system_generated/logs/transcript.jsonl", lines(
      turn(1, 0, 100, [{ name: "read_file", args: {} }, { name: "edit_file", args: {} }]),
      result(2, SEC),
      result(3, 2 * SEC, failed),
      result(3, 2 * SEC, failed),
      turn(4, 3 * SEC, 100),
    ));
    expect((await read()).events[1]!.errorTools).toEqual([{ name: "edit_file", category: "not_found" }]);
  });

  it("names the MCP servers behind calls, and takes Turn 1 only from conversations that start in range", async () => {
    const day = 24 * 60 * MIN;
    await put("brain/old/.system_generated/logs/transcript.jsonl", lines(turn(1, -10 * day, 20_000), turn(2, 0, 400_000)));
    await put("brain/new/.system_generated/logs/transcript.jsonl", lines(
      turn(1, 0, 22_000, [{ name: "call_mcp_tool", args: { ServerName: '"supabase_mcp"', ToolName: '"list_tables"' } }]),
    ));
    const ag = summarizeUsage(await read(), { now: NOW, range: "7d" }).insights.schemaTax.antigravity!;
    expect(ag).toMatchObject({ sessions: 2, medianTurn1ContextTokens: 22_000, mcpCalls: 1, topMcpServers: [{ server: "supabase_mcp", calls: 1 }] });
  });
});

describe("parse health from the logs", () => {
  it("is ok for logs it understands, including records without usage", async () => {
    await put("codex/a.jsonl", lines(cx.meta(), cx.model, { timestamp: at(0), type: "world_state", payload: { state: {} } }, cx.tokens(SEC, "r1")));
    await put("claude/p/s.jsonl", lines(
      { type: "last-prompt", sessionId: "s" },
      { type: "brand-new-record", note: "no tokens here" },
      { type: "user", timestamp: at(0), message: { role: "user", content: "what does input_tokens mean?" } },
    ));
    expect(health(await read())).toMatchObject({ status: "ok", filesScanned: 2, warnings: [] });
  });

  it("counts broken lines and token records it can't read", async () => {
    await put("codex/a.jsonl", lines(
      cx.meta(), cx.model,
      '{"timestamp":"x","type":"response_item","payload":{"ty',
      cx.tokens(SEC, "r1", { prompt: 12, completion: 3 }),
      { timestamp: at(0), type: "token_usage_v2", payload: { usage: { input_tokens: 5 } } },
    ));
    const h = health(await read());
    expect(h).toMatchObject({ status: "warn", malformedLines: 1, droppedUsageLines: 2 });
    expect(h.byTool.codex.unknownTypes).toEqual([{ type: "token_usage_v2", count: 1 }]);
  });

  it("doesn't recount a file it has already read", async () => {
    const path = "codex/a.jsonl";
    await put(path, lines(cx.meta(), "{broken", cx.tokens(SEC, "r1")));
    const reader = new UsageReader(sources);
    await reader.read(NOW.getTime());
    await put(path, lines(cx.meta(), "{broken", cx.tokens(SEC, "r1"), cx.tokens(2 * SEC, "r2")));
    const log = await reader.read(NOW.getTime());
    expect(log.events).toHaveLength(2);
    expect(health(log).malformedLines).toBe(1);
  });

  it.skipIf(process.getuid?.() === 0)("reports files it isn't allowed to open", async () => {
    const path = await put("codex/a.jsonl", lines(cx.meta()));
    await chmod(path, 0o000);
    expect(health(await read())).toMatchObject({ status: "warn", unreadableFiles: 1 });
  });

  it("flags unpriced models, and never values their work at nothing", async () => {
    await put("codex/a.jsonl", lines(cx.meta(), { ...cx.model, payload: { model: "gpt-unknown", cwd: "/repo" } }, cx.tokens(SEC, "r1")));
    const data = summarizeUsage(await read(), { now: NOW, plans: { codex: { name: "Plus", monthlyUsd: 20, source: "set" } } });
    expect(data.parseHealth).toMatchObject({ status: "warn", unpricedModels: ["gpt-unknown"] });
    expect(data.tools.find((t) => t.tool === "codex")!.multiple).toBeNull();
    const text = formatUsage(data);
    expect(text).toContain("Worth          not priced");
    expect(text).toContain("Parse health     WARN");
    expect(text).not.toContain("0.0×");
  });

  it("scopes figures shared between agents when asked for one agent", async () => {
    await put("codex/a.jsonl", lines(cx.meta(), cx.model, cx.tokens(SEC, "r1"), cx.command(2 * SEC, "i1", "cat shared.ts")));
    await put("claude/p/s.jsonl", lines({
      type: "assistant", timestamp: at(0), sessionId: "s", cwd: "/repo",
      message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 5, output_tokens: 5 }, content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/repo/shared.ts" } }] },
    }));
    const both = await loadUsage("7d", { sources }, NOW);
    const codex = await loadUsage("7d", { sources, agent: "codex" }, NOW);
    expect(both.insights.hotFiles[0]).toMatchObject({ touches: 2, tools: ["claude", "codex"] });
    expect(codex.insights.hotFiles[0]).toMatchObject({ touches: 1, tools: ["codex"] });
  });
});

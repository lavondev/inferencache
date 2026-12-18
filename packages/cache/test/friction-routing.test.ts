import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  analyzeErrorClusters,
  analyzeSubagentRouting,
  categorizeToolError,
  classifyModelTier,
} from "../src/diagnostics/friction-routing.ts";
import { formatUsage, summarizeUsage, UsageReader, type LogSources, type UsageEvent, type UsageLog } from "../src/usage.ts";
import { modelName } from "../src/usage-insights.ts";

const MIN = 60_000;
const NOW = new Date();
NOW.setHours(12, 0, 0, 0);
const at = (msBefore: number): string => new Date(NOW.getTime() - msBefore).toISOString();

let root = "";
const roots: string[] = [];

async function freshRoot(): Promise<LogSources> {
  root = await mkdtemp(join(tmpdir(), "inferencache-fr-"));
  roots.push(root);
  await mkdir(join(root, "claude", "projects", "-proj"), { recursive: true });
  await mkdir(join(root, "codex", "sessions", "2026", "12", "07"), { recursive: true });
  await mkdir(join(root, "antigravity", "brain"), { recursive: true });
  return {
    claude: [join(root, "claude", "projects")],
    codex: [join(root, "codex", "sessions")],
    antigravity: [join(root, "antigravity", "brain")],
    claudeConfig: [],
  };
}

beforeEach(async () => {
  await freshRoot();
});

afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

const claudeFile = (name = "session-1.jsonl"): string => join(root, "claude", "projects", "-proj", name);
const agFile = (convId = "conv-1"): string => join(root, "antigravity", "brain", convId, ".system_generated", "logs", "transcript.jsonl");
const lines = (...l: string[]): string => l.map((x) => `${x}\n`).join("");
const sources = (): LogSources => ({
  claude: [join(root, "claude", "projects")],
  codex: [join(root, "codex", "sessions")],
  antigravity: [join(root, "antigravity", "brain")],
  claudeConfig: [],
});

function claudeAssistant(opts: {
  id: string;
  ts: string;
  model?: string;
  session?: string;
  input?: number;
  output?: number;
  content?: unknown[];
  subagent?: boolean;
}): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: opts.ts,
    sessionId: opts.session ?? "cc-1",
    cwd: "/home/me/proj",
    requestId: `req_${opts.id}`,
    message: {
      id: opts.id,
      model: opts.model ?? "claude-opus-5-5",
      role: "assistant",
      content: opts.content ?? [{ type: "text", text: "ok" }],
      usage: {
        input_tokens: opts.input ?? 1000,
        output_tokens: opts.output ?? 500,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  });
}

function claudeToolResult(ts: string, toolUseId: string, isError: boolean, content: unknown, session = "cc-1"): string {
  return JSON.stringify({
    type: "user",
    timestamp: ts,
    sessionId: session,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: toolUseId, is_error: isError, content }],
    },
  });
}

function agTurn(
  step: number,
  ts: string,
  opts: {
    model?: string;
    input?: number;
    output?: number;
    cacheRead?: number;
    tools?: { name: string; args?: Record<string, string> }[];
  } = {},
): string {
  return JSON.stringify({
    step_index: step,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: ts,
    model: opts.model ?? "gemini-4-neon-high",
    input_tokens: opts.input ?? 10_000,
    cache_read_tokens: opts.cacheRead ?? 0,
    output_tokens: opts.output ?? 1_000,
    ...(opts.tools ? { tool_calls: opts.tools.map((t) => ({ name: t.name, args: t.args ?? {} })) } : {}),
  });
}

function logOf(events: UsageEvent[]): UsageLog {
  return {
    events,
    codexLimits: null,
    found: { claude: true, codex: true, antigravity: true },
    dirs: { claude: ["/c"], codex: ["/x"], antigravity: ["/a"] },
    files: { claude: 1, codex: 1, antigravity: 1 },
    sources: { claude: ["/c"], codex: ["/x"], antigravity: ["/a"], claudeConfig: [] },
  };
}

const ev = (
  tool: "claude" | "codex" | "antigravity",
  msBefore: number,
  valueUsd: number,
  extra: Partial<UsageEvent> = {},
): UsageEvent => ({
  tool,
  ts: NOW.getTime() - msBefore,
  model: tool === "claude" ? "claude-opus-5-5" : tool === "codex" ? "gpt-5.4" : "gemini-4-neon-high",
  usage: { input: 1000, output: 500, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 },
  valueUsd,
  session: "s-1",
  project: "/home/me/proj",
  ...extra,
});

describe("categorizeToolError", () => {
  it("categorizes errors into safe enums with accurate precedence and never retains raw text", () => {
    expect(categorizeToolError("Bash", "Exit code 1\nFAIL test/foo.test.ts")).toBe("exit_nonzero");
    expect(categorizeToolError("Bash", "Exit code 127\nbash: rg: command not found")).toBe("not_found");
    expect(categorizeToolError("Bash", "Command exited with code 1\nEPERM: operation not permitted")).toBe("permission_denied");
    expect(categorizeToolError("run_command", "Command exited with code 124\nCommand timed out after 5s")).toBe("timeout");
    expect(categorizeToolError("read_file", "ENOENT: no such file or directory")).toBe("not_found");
    expect(categorizeToolError("mcp__supabase__execute_sql", "relation foo does not exist")).toBe("mcp_error");
    expect(categorizeToolError("mcp__vercel__get_deployment", "HTTP 401 Unauthorized")).toBe("permission_denied");
    expect(categorizeToolError("execute_sql", "syntax error near SELECT", true)).toBe("mcp_error");
    expect(categorizeToolError("Edit", "old_string not unique in file")).toBe("other");
  });

  it("classifies model tiers consistently across Claude, Gemini, and OpenAI", () => {
    expect(classifyModelTier("claude-opus-5-5")).toBe("flagship");
    expect(classifyModelTier("claude-sonnet-5-5")).toBe("mid");
    expect(classifyModelTier("claude-haiku-5-5")).toBe("fast");
    expect(classifyModelTier("gemini-4-carbon-high")).toBe("flagship");
    expect(classifyModelTier("gemini-4-neon-high")).toBe("flagship");
    expect(classifyModelTier("gemini-4-hydrogen")).toBe("mid");
    expect(classifyModelTier("gemini-3.8-flash")).toBe("fast");
    expect(classifyModelTier("gemini-3.5-flash-lite")).toBe("fast");
    expect(classifyModelTier("gemini-unknown-99")).toBe("unknown");
    expect(classifyModelTier("gpt-5.4-mini")).toBe("fast");
    expect(classifyModelTier("gpt-5.4-pro")).toBe("flagship");
    expect(classifyModelTier(null)).toBe("unknown");
  });
});

describe("log reader error & subagent launch ingestion", () => {
  it("attaches Claude Code tool_result errors to the following recovery turn, preserves across content blocks, and drops secrets", async () => {
    const secret = "sk_live_SUPER_SECRET_KEY_DO_NOT_LEAK";
    const logLines = [
      claudeAssistant({
        id: "msg_1",
        ts: at(10 * MIN),
        content: [{ type: "tool_use", id: "toolu_bash_1", name: "Bash", input: { command: "npm test" } }],
      }),
      claudeToolResult(at(9 * MIN), "toolu_bash_1", true, `Exit code 1\nFAIL test/a.test.ts\n${secret}`),
      // Recovery turn split across two lines sharing the same message.id + requestId.
      claudeAssistant({
        id: "msg_2",
        ts: at(8 * MIN),
        input: 50_000,
        output: 10_000,
        content: [{ type: "thinking", thinking: "fixing..." }],
      }),
      claudeAssistant({
        id: "msg_2",
        ts: at(8 * MIN),
        input: 50_000,
        output: 10_000,
        content: [{ type: "tool_use", id: "toolu_mcp_1", name: "mcp__vercel__create_observability_query", input: {} }],
      }),
      // Non-error tool_result must NOT be counted as an error.
      claudeToolResult(at(7 * MIN), "toolu_mcp_1", false, "ok"),
      claudeAssistant({
        id: "msg_3",
        ts: at(6 * MIN),
        content: [{ type: "tool_use", id: "toolu_mcp_2", name: "mcp__vercel__create_observability_query", input: {} }],
      }),
      // Array-style tool_result content with is_error: true.
      claudeToolResult(at(5 * MIN), "toolu_mcp_2", true, [{ type: "text", text: `Invalid metric ${secret}` }]),
      claudeAssistant({
        id: "msg_4",
        ts: at(4 * MIN),
        input: 20_000,
        output: 5_000,
      }),
    ];

    await writeFile(claudeFile(), lines(...logLines));
    const log = await new UsageReader(sources()).read(NOW.getTime());

    expect(log.events).toHaveLength(4);
    expect(log.events[0]!.errorTools).toBeUndefined();
    expect(log.events[1]!.errorTools).toEqual([{ name: "Bash", category: "exit_nonzero" }]);
    expect(log.events[2]!.errorTools).toBeUndefined();
    expect(log.events[3]!.errorTools).toEqual([{ name: "mcp__vercel__create_observability_query", category: "mcp_error" }]);

    // Privacy invariant: raw error text & secrets never appear anywhere in parsed output or insights.
    const data = summarizeUsage(log, { now: NOW, range: "24h" });
    expect(JSON.stringify(data)).not.toContain(secret);
    expect(formatUsage(data)).not.toContain(secret);
  });

  it("handles incremental tailing of Claude Code errors across reads", async () => {
    const reader = new UsageReader(sources());
    await writeFile(
      claudeFile(),
      lines(
        claudeAssistant({
          id: "msg_1",
          ts: at(5 * MIN),
          content: [{ type: "tool_use", id: "toolu_1", name: "Bash" }],
        }),
        claudeToolResult(at(4 * MIN), "toolu_1", true, "EPERM: operation not permitted"),
      ),
    );
    const first = await reader.read(NOW.getTime());
    expect(first.events).toHaveLength(1);

    await appendFile(claudeFile(), lines(claudeAssistant({ id: "msg_2", ts: at(3 * MIN), output: 1000 })));
    const second = await reader.read(NOW.getTime());
    expect(second.events).toHaveLength(2);
    expect(second.events[1]!.errorTools).toEqual([{ name: "Bash", category: "permission_denied" }]);
  });

  it("parses Antigravity GENERIC errors, ERROR_MESSAGE lines, and invoke_subagent Model/TypeName args", async () => {
    await mkdir(join(root, "antigravity", "brain", "conv-ag", ".system_generated", "logs"), { recursive: true });
    const secret = "Bearer_SECRET_TOKEN_XYZ";
    await writeFile(
      agFile("conv-ag"),
      lines(
        agTurn(1, at(12 * MIN), {
          tools: [
            { name: "run_command", args: { CommandLine: '"npm test"' } },
            { name: "invoke_subagent", args: { Model: '"flash"', TypeName: '"research"' } },
          ],
        }),
        // Exit code 0 must NOT trigger an error.
        JSON.stringify({ step_index: 2, type: "GENERIC", status: "DONE", created_at: at(11 * MIN), content: "Command exited with code 0" }),
        // Non-zero exit in GENERIC triggers exit_nonzero on run_command.
        JSON.stringify({
          step_index: 3,
          type: "GENERIC",
          status: "DONE",
          created_at: at(10 * MIN),
          content: `Command exited with code 1\nFAIL packages/cache/test/a.test.ts\n${secret}`,
        }),
        agTurn(4, at(9 * MIN), {
          tools: [{ name: "call_mcp_tool", args: { ServerName: '"supabase"', ToolName: '"execute_sql"' } }],
        }),
        JSON.stringify({
          step_index: 5,
          type: "ERROR_MESSAGE",
          created_at: at(8 * MIN),
          error: `Error: column missing ${secret}`,
        }),
        agTurn(6, at(7 * MIN), {
          tools: [{ name: "invoke_subagent", args: { TypeName: '"browser"' } }], // omitted Model defaults to "inherit"
        }),
      ),
    );

    const log = await new UsageReader(sources()).read(NOW.getTime());
    expect(log.events).toHaveLength(3);
    expect(log.events[0]!.subagentLaunches).toEqual([{ model: "flash", typeName: "research" }]);
    expect(log.events[1]!.errorTools).toEqual([{ name: "run_command", category: "exit_nonzero" }]);
    expect(log.events[2]!.errorTools).toEqual([{ name: "execute_sql", category: "mcp_error" }]);
    expect(log.events[2]!.subagentLaunches).toEqual([{ model: "inherit", typeName: "browser" }]);

    const data = summarizeUsage(log, { now: NOW, range: "24h" });
    expect(JSON.stringify(data)).not.toContain(secret);
  });
});

describe("F-16 recurring tool friction & error-cluster detector", () => {
  it("does not emit recurring clusters or findings below 5 errors per tool, while still detecting 3-turn retry streaks", () => {
    const events = [
      ev("claude", 10 * MIN, 1.0),
      ev("claude", 9 * MIN, 1.0, { errorTools: [{ name: "Bash", category: "exit_nonzero" }] }),
      ev("claude", 8 * MIN, 1.0, { errorTools: [{ name: "Bash", category: "exit_nonzero" }] }),
      ev("claude", 7 * MIN, 1.0, { errorTools: [{ name: "Bash", category: "exit_nonzero" }] }),
      ev("claude", 6 * MIN, 1.0),
      ev("claude", 5 * MIN, 1.0, { errorTools: [{ name: "Edit", category: "other" }] }),
    ];
    const data = summarizeUsage(logOf(events), { now: NOW, range: "24h" });
    expect(data.insights.errorClusters.clusters).toHaveLength(0);
    expect(data.insights.errorClusters.retryStreaks).toEqual([
      { tool: "claude", session: "s-1", name: "Bash", turns: 3, recoveryUsd: 3.0, recoveryTokens: 4_500 },
    ]);
    expect(data.insights.findings.some((f) => f.id.endsWith("-error-clusters"))).toBe(false);
  });

  it("counts recovery tokens at full price only, leaving out cache reads, in the clusters and the activity timeline", () => {
    const usage = { input: 2_000, output: 800, cacheRead: 150_000, cacheWrite5m: 1_200, cacheWrite1h: 0 };
    const failed = { usage, errorTools: [{ name: "Bash", category: "exit_nonzero" as const }] };
    const events = [ev("claude", 10 * MIN, 1.0, { usage }), ev("claude", 9 * MIN, 0.5, failed), ev("claude", 8 * MIN, 0.5, failed)];
    const data = summarizeUsage(logOf(events), { now: NOW, range: "24h" });
    const claude = data.insights.errorClusters.byTool.find((t) => t.tool === "claude")!;
    expect(claude.recoveryUsd).toBeCloseTo(1.0, 10);
    expect(claude.recoveryTokens).toBe(2 * 4_000);
    expect(data.insights.errorClusters.totalRecoveryTokens).toBe(8_000);
    const wasteTokens = data.timeline.activity.reduce((a, b) => a + (b.tools.claude?.wasteTokens ?? 0), 0);
    expect(wasteTokens).toBe(8_000);
  });

  it("detects recurring clusters (>= 5 errors), splits parallel turn cost, and emits lever (< $10) vs waste (>= $10)", () => {
    // Claude: 5 Bash errors totaling $11.50 -> "waste", plus 1 retry streak of 3 turns.
    // Antigravity: 6 execute_sql errors totaling $4.80 -> "lever".
    const events: UsageEvent[] = [
      ev("claude", 60 * MIN, 1.0, { session: "c1" }),
      ev("claude", 59 * MIN, 2.0, { session: "c1", errorTools: [{ name: "Bash", category: "exit_nonzero" }] }),
      ev("claude", 58 * MIN, 2.5, { session: "c1", errorTools: [{ name: "Bash", category: "exit_nonzero" }] }),
      ev("claude", 57 * MIN, 3.0, { session: "c1", errorTools: [{ name: "Bash", category: "permission_denied" }] }),
      ev("claude", 56 * MIN, 1.0, { session: "c1" }),
      // Turn with 2 errors on Bash and 1 error on Read ($4.00 split $2.00 each across 2 distinct failing tools).
      ev("claude", 55 * MIN, 4.0, {
        session: "c1",
        errorTools: [
          { name: "Bash", category: "exit_nonzero" },
          { name: "Bash", category: "exit_nonzero" },
          { name: "Read", category: "not_found" },
        ],
      }),
      ...Array.from({ length: 6 }, (_, i) =>
        ev("antigravity", (40 - i) * MIN, 0.8, {
          session: "a1",
          errorTools: [{ name: "execute_sql", category: "mcp_error" }],
        }),
      ),
    ];

    const data = summarizeUsage(logOf(events), { now: NOW, range: "24h" });
    const ec = data.insights.errorClusters;
    expect(ec.clusters).toHaveLength(2);

    const agSql = ec.clusters.find((c) => c.tool === "antigravity" && c.name === "execute_sql")!;
    expect(agSql).toMatchObject({
      errors: 6,
      recoveryTurns: 6,
      retryStreaks: 1,
      maxRetryStreak: 6,
      dominantCategory: "mcp_error",
    });
    expect(agSql.recoveryUsd).toBeCloseTo(4.8, 6);

    const ccBash = ec.clusters.find((c) => c.tool === "claude" && c.name === "Bash")!;
    expect(ccBash).toMatchObject({
      errors: 5,
      recoveryTurns: 4,
      retryStreaks: 1,
      maxRetryStreak: 3,
      dominantCategory: "exit_nonzero",
    });
    expect(ccBash.recoveryUsd).toBeCloseTo(9.5, 6); // 2.0 + 2.5 + 3.0 + (4.0 / 2)

    const ccFinding = data.insights.findings.find((f) => f.id === "claude-error-clusters")!;
    expect(ccFinding.kind).toBe("waste"); // Claude total recovery USD = 2 + 2.5 + 3 + 4 = $11.50 >= $10

    const agFinding = data.insights.findings.find((f) => f.id === "antigravity-error-clusters")!;
    expect(agFinding.kind).toBe("lever"); // Antigravity total recovery USD = $4.80 < $10

    const text = formatUsage(data);
    expect(text).toContain("Tool errors");
    expect(text).toContain("Recurring tool error clusters");
    expect(text).toContain("execute_sql");
    expect(text).toContain("Bash");
  });

  it("handles unpriced recovery turns safely without NaN", () => {
    const events = Array.from({ length: 5 }, (_, i) =>
      ev("claude", (10 - i) * MIN, 0, {
        valueUsd: null,
        model: "unknown-model",
        errorTools: [{ name: "Bash", category: "exit_nonzero" }],
      }),
    );
    const report = analyzeErrorClusters(events);
    expect(report.clusters[0]).toMatchObject({ name: "Bash", errors: 5, recoveryUsd: 0 });
  });
});

describe("F-19 empirical model-routing & subagent policy advisor", () => {
  it("emits antigravity-subagent-routing lever when >= 5 launches and >= 50% used inherit", () => {
    const events: UsageEvent[] = [
      ev("antigravity", 30 * MIN, 1.0, {
        session: "ag-1",
        subagentLaunches: [
          { model: "inherit", typeName: "research" },
          { model: "inherit", typeName: "browser" },
        ],
      }),
      ev("antigravity", 20 * MIN, 1.0, {
        session: "ag-1",
        subagentLaunches: [
          { model: "inherit", typeName: "research" },
          { model: "flash", typeName: "browser" },
          { model: "flash_lite", typeName: "self" },
          { model: "pro", typeName: "self" },
        ],
      }),
      // Claude Code subagent turns across Opus and Sonnet
      ev("claude", 15 * MIN, 4.0, { session: "cc:sub1", isSubagent: true, model: "claude-opus-5-5" }),
      ev("claude", 14 * MIN, 4.0, { session: "cc:sub1", isSubagent: true, model: "claude-opus-5-5" }),
      ev("claude", 13 * MIN, 2.0, { session: "cc:sub2", isSubagent: true, model: "claude-sonnet-5-5" }),
      ev("claude", 12 * MIN, 5.0, { session: "cc-main", isSubagent: false, model: "claude-opus-5-5" }),
    ];

    const data = summarizeUsage(logOf(events), { now: NOW, range: "24h" });
    const sr = data.insights.subagentRouting;

    // 6 launches: 3 inherit (50%), 1 flash, 1 flash_lite, 1 pro
    expect(sr.antigravityLaunches).toMatchObject({
      total: 6,
      inheritCount: 3,
      flashCount: 1,
      flashLiteCount: 1,
      proCount: 1,
      otherCount: 0,
      inheritShare: 0.5,
    });
    expect(sr.antigravityLaunches.byTypeName).toEqual([
      { typeName: "research", total: 2, inheritCount: 2, inheritShare: 1, byModel: { inherit: 2 } },
      { typeName: "browser", total: 2, inheritCount: 1, inheritShare: 0.5, byModel: { inherit: 1, flash: 1 } },
      { typeName: "self", total: 2, inheritCount: 0, inheritShare: 0, byModel: { flash_lite: 1, pro: 1 } },
    ]);

    expect(sr.claudeSubagents).toMatchObject({
      sessions: 2,
      events: 3,
      valueUsd: 10,
      flagshipShare: 0.8,
    });
    expect(sr.claudeSubagents.byModel.map((m) => [m.label, m.tier, m.events, m.shareOfValue])).toEqual([
      ["Opus 5.5", "flagship", 2, 0.8],
      ["Sonnet 5.5", "mid", 1, 0.2],
    ]);

    const finding = data.insights.findings.find((f) => f.id === "antigravity-subagent-routing")!;
    expect(finding).toMatchObject({
      tool: "antigravity",
      kind: "lever",
      figure: "50%",
    });

    const text = formatUsage(data);
    expect(text).toContain("Subagent route");
    expect(text).toContain("Subagent mix");
    expect(text).toContain("Subagent & model routing");
    expect(text).toContain("Antigravity launches");
    expect(text).toContain("Claude Code subagents");
  });

  it("does NOT emit antigravity-subagent-routing when < 5 launches or < 50% inherit", () => {
    const underCount = analyzeSubagentRouting(
      [
        ev("antigravity", 10 * MIN, 1.0, {
          subagentLaunches: [
            { model: "inherit", typeName: "research" },
            { model: "inherit", typeName: "research" },
            { model: "inherit", typeName: "research" },
            { model: "inherit", typeName: "research" },
          ],
        }),
      ],
      modelName,
    );
    expect(underCount.antigravityLaunches.total).toBe(4);
    expect(
      summarizeUsage(logOf([ev("antigravity", 10 * MIN, 1.0, { subagentLaunches: Array(4).fill({ model: "inherit", typeName: "research" }) })]), {
        now: NOW,
        range: "24h",
      }).insights.findings.some((f) => f.id === "antigravity-subagent-routing"),
    ).toBe(false);

    const underShare = summarizeUsage(
      logOf([
        ev("antigravity", 10 * MIN, 1.0, {
          subagentLaunches: [
            { model: "inherit", typeName: "research" },
            { model: "inherit", typeName: "browser" },
            { model: "flash", typeName: "research" },
            { model: "flash", typeName: "browser" },
            { model: "flash_lite", typeName: "self" },
          ],
        }),
      ]),
      { now: NOW, range: "24h" },
    );
    expect(underShare.insights.subagentRouting.antigravityLaunches.inheritShare).toBeCloseTo(0.4, 6);
    expect(underShare.insights.findings.some((f) => f.id === "antigravity-subagent-routing")).toBe(false);
  });

  it("handles prototype-polluting model names safely without mutating Object.prototype", () => {
    const res = analyzeSubagentRouting(
      [
        ev("antigravity", 10 * MIN, 1.0, {
          subagentLaunches: [
            { model: "__proto__", typeName: "research" },
            { model: "constructor", typeName: "research" },
            { model: "toString", typeName: "research" },
            { model: "flash", typeName: "research" },
          ],
        }),
      ],
      modelName,
    );
    expect(res.antigravityLaunches.byTypeName[0]!.byModel).toEqual({ tostring: 1, flash: 1 });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

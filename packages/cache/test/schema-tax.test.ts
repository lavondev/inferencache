import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeSchemaTax, parseClaudeMcpServer, schemaTaxFinding } from "../src/diagnostics/schema-tax.ts";
import { formatUsage, summarizeUsage, UsageReader, type LogSources } from "../src/usage.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = new Date("2026-12-10T12:00:00.000Z");
const at = (msBefore: number): string => new Date(NOW.getTime() - msBefore).toISOString();

let root: string;
const roots: string[] = [];

async function freshRoot(): Promise<LogSources> {
  root = await mkdtemp(join(tmpdir(), "inferencache-schema-tax-"));
  roots.push(root);
  await mkdir(join(root, "claude", "projects", "-proj"), { recursive: true });
  await mkdir(join(root, "codex", "sessions"), { recursive: true });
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
const agFile = (convId: string): string => join(root, "antigravity", "brain", convId, ".system_generated", "logs", "transcript.jsonl");
const lines = (...l: string[]): string => l.map((x) => `${x}\n`).join("");

function toolDef(name: string, pad = 0): { name: string; description: string; input_schema: { type: string } } {
  return {
    name,
    description: "x".repeat(pad),
    input_schema: { type: "object" },
  };
}

function shapeLine(opts: {
  sessionId: string;
  ts?: string;
  shapeHash?: string;
  system?: unknown;
  tools: ReturnType<typeof toolDef>[];
}): string {
  return JSON.stringify({
    type: "api-request-shape",
    sessionId: opts.sessionId,
    shapeHash: opts.shapeHash ?? `hash-${opts.sessionId}`,
    ...(opts.ts ? { timestamp: opts.ts } : {}),
    shape: {
      system: opts.system ?? "You are Claude Code.",
      tools: opts.tools,
    },
  });
}

function toolsUsedLine(sessionId: string, tools: string[]): string {
  return JSON.stringify({
    type: "tools-used",
    sessionId,
    tools,
  });
}

function attachmentLine(sessionId: string, ts: string, payload: unknown, uuid?: string): string {
  return JSON.stringify({
    type: "attachment",
    sessionId,
    timestamp: ts,
    ...(uuid ? { uuid } : {}),
    attachment: payload,
  });
}

function claudeReply(opts: {
  id: string;
  sessionId: string;
  ts: string;
  tools?: string[];
  input?: number;
  read?: number;
  write5m?: number;
  output?: number;
}): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: opts.ts,
    sessionId: opts.sessionId,
    cwd: "/home/me/proj",
    requestId: `req_${opts.id}`,
    message: {
      id: opts.id,
      model: "claude-opus-5-5",
      role: "assistant",
      content: (opts.tools ?? []).map((name, idx) => ({ type: "tool_use", id: `tu_${opts.id}_${idx}`, name, input: {} })),
      usage: {
        input_tokens: opts.input ?? 1_000,
        output_tokens: opts.output ?? 200,
        cache_read_input_tokens: opts.read ?? 10_000,
        cache_creation_input_tokens: opts.write5m ?? 0,
        cache_creation: { ephemeral_5m_input_tokens: opts.write5m ?? 0, ephemeral_1h_input_tokens: 0 },
      },
    },
  });
}

function agTurn(
  step: number,
  ts: string,
  opts: { input?: number; cacheRead?: number; output?: number; tools?: string[] } = {},
): string {
  return JSON.stringify({
    step_index: step,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: ts,
    model: "gemini-4-neon-high",
    input_tokens: opts.input ?? 0,
    cache_read_tokens: opts.cacheRead ?? 0,
    output_tokens: opts.output ?? 500,
    ...(opts.tools ? { tool_calls: opts.tools.map((name) => ({ name, args: {} })) } : {}),
  });
}

describe("parseClaudeMcpServer", () => {
  it("extracts server names from mcp__<server>__* tool names including single underscores", () => {
    expect(parseClaudeMcpServer("mcp__ccd_turn__update_plan")).toBe("ccd_turn");
    expect(parseClaudeMcpServer("mcp__vercel-plugin_vercel__list_deployments")).toBe("vercel-plugin_vercel");
    expect(parseClaudeMcpServer("mcp__github__get_pr__files")).toBe("github");
    expect(parseClaudeMcpServer("Bash")).toBeNull();
    expect(parseClaudeMcpServer("mcp_single_underscore")).toBeNull();
    expect(parseClaudeMcpServer("mcp__missing_tool")).toBeNull();
    expect(parseClaudeMcpServer("mcp____empty_server")).toBeNull();
  });
});

describe("Claude Code schema tax, MCP servers, and attachments", () => {
  it("measures unused tools, deduplicates shapes/attachments, ranks dead MCP servers, and emits a lever finding", async () => {
    const sources: LogSources = {
      claude: [join(root, "claude", "projects")],
      codex: [join(root, "codex", "sessions")],
      antigravity: [join(root, "antigravity", "brain")],
      claudeConfig: [],
    };

    const bash = toolDef("Bash", 20);
    const read = toolDef("Read", 20);
    const stripe1 = toolDef("mcp__stripe__create_customer", 340);
    const stripe2 = toolDef("mcp__stripe__list_invoices", 340);
    const vercel1 = toolDef("mcp__vercel__list_projects", 140);
    const ccd1 = toolDef("mcp__ccd_turn__update_plan", 60);
    const rare1 = toolDef("mcp__rare__inspect", 500);

    const toolsS1 = [bash, read, stripe1, stripe2, vercel1, ccd1, rare1]; // 7 tools
    const toolsOther = [bash, read, stripe1, stripe2, vercel1, ccd1]; // 6 tools (rare only in 1/4 = 25% < 50%)

    const expectedS1Bytes = toolsS1.reduce((a, t) => a + Buffer.byteLength(JSON.stringify(t), "utf8"), 0);
    const expectedOtherBytes = toolsOther.reduce((a, t) => a + Buffer.byteLength(JSON.stringify(t), "utf8"), 0);
    const expectedAvgBytes = (expectedS1Bytes + expectedOtherBytes * 3) / 4;

    const snapPayload = { type: "environment", snapshot: "A".repeat(2048) };
    const snapBytes = Buffer.byteLength(JSON.stringify(snapPayload), "utf8");

    // Session 1: split across a.jsonl and resumed b.jsonl with duplicated shape, reply, tools-used, and uuid attachment.
    await writeFile(
      claudeFile("s1-a.jsonl"),
      lines(
        shapeLine({ sessionId: "s1", ts: at(4 * HOUR), shapeHash: "h1", system: { text: "sys" }, tools: toolsS1 }),
        attachmentLine("s1", at(4 * HOUR), snapPayload, "att-uuid-1"),
        claudeReply({ id: "m1", sessionId: "s1", ts: at(4 * HOUR - MIN), tools: ["Bash", "Read"] }),
        toolsUsedLine("s1", ["Bash", "mcp__ccd_turn__update_plan"]),
      ),
    );
    await writeFile(
      claudeFile("s1-b.jsonl"),
      lines(
        // Copied lines from s1-a plus one new reply calling vercel once & a second attachment.
        shapeLine({ sessionId: "s1", ts: at(4 * HOUR), shapeHash: "h1", system: { text: "sys" }, tools: toolsS1 }),
        shapeLine({ sessionId: "s1", ts: at(3 * HOUR), shapeHash: "h1", system: { text: "sys" }, tools: toolsS1 }),
        attachmentLine("s1", at(4 * HOUR), snapPayload, "att-uuid-1"),
        attachmentLine("s1", at(3 * HOUR), snapPayload, "att-uuid-2"),
        claudeReply({ id: "m1", sessionId: "s1", ts: at(4 * HOUR - MIN), tools: ["Bash", "Read"] }),
        claudeReply({ id: "m2", sessionId: "s1", ts: at(3 * HOUR - MIN), tools: ["mcp__vercel__list_projects", ...Array(50).fill("Bash")] }),
        toolsUsedLine("s1", ["Bash", "mcp__ccd_turn__update_plan"]),
      ),
    );

    // Session 2: calls only Bash (50 times). Used: 1 of 6 (5/6 unused).
    await writeFile(
      claudeFile("s2.jsonl"),
      lines(
        shapeLine({ sessionId: "s2", ts: at(3 * HOUR), shapeHash: "h2", tools: toolsOther }),
        claudeReply({ id: "m20", sessionId: "s2", ts: at(3 * HOUR - MIN), tools: Array(50).fill("Bash") }),
      ),
    );

    // Session 3: calls Bash (50 times) and ccd_turn via tools-used (1 time). Used: 2 of 6 (4/6 unused).
    await writeFile(
      claudeFile("s3.jsonl"),
      lines(
        shapeLine({ sessionId: "s3", ts: at(2 * HOUR), shapeHash: "h3", tools: toolsOther }),
        claudeReply({ id: "m30", sessionId: "s3", ts: at(2 * HOUR - MIN), tools: Array(50).fill("Bash") }),
        toolsUsedLine("s3", ["mcp__ccd_turn__update_plan"]),
      ),
    );

    // Session 4: calls Bash (46 times) + Read (1 time). Used: 2 of 6 (4/6 unused).
    await writeFile(
      claudeFile("s4.jsonl"),
      lines(
        shapeLine({ sessionId: "s4", ts: at(HOUR), shapeHash: "h4", tools: toolsOther }),
        claudeReply({ id: "m40", sessionId: "s4", ts: at(HOUR - MIN), tools: ["Read", ...Array(46).fill("Bash")] }),
      ),
    );

    // Old session (20 days ago) — must be excluded in 7d range!
    await writeFile(
      claudeFile("old.jsonl"),
      lines(
        shapeLine({ sessionId: "old", ts: at(20 * DAY), shapeHash: "hold", tools: [bash, stripe1] }),
        attachmentLine("old", at(20 * DAY), snapPayload, "att-old"),
        claudeReply({ id: "mold", sessionId: "old", ts: at(20 * DAY - MIN), tools: ["Bash"] }),
      ),
    );

    const log = await new UsageReader(sources).read(NOW.getTime());
    // Raw attachment snapshot payloads must never be retained in memory on UsageLog.
    expect(JSON.stringify(log.claudeSchemas)).not.toContain("AAAA");

    const data7d = summarizeUsage(log, { now: NOW, range: "7d" });
    const cc = data7d.insights.schemaTax.claude!;
    expect(cc).not.toBeNull();
    expect(cc.sessionsWithShape).toBe(4);
    expect(cc.avgDeclaredTools).toBeCloseTo((7 + 6 + 6 + 6) / 4, 6);
    // Unused: s1 (3/7: stripe1, stripe2, rare1), s2 (5/6), s3 (4/6), s4 (4/6).
    const expectedUnusedShare = (3 / 7 + 5 / 6 + 4 / 6 + 4 / 6) / 4;
    expect(cc.avgUnusedShare).toBeCloseTo(expectedUnusedShare, 6);
    expect(cc.avgUnusedTools).toBeCloseTo((3 + 5 + 4 + 4) / 4, 6);
    expect(cc.avgSchemaBytesPerTurn).toBeCloseTo(expectedAvgBytes, 6);
    expect(cc.avgSchemaTokensPerTurn).toBeCloseTo(expectedAvgBytes / 4, 6);
    // Attachments in 7d: att-uuid-1 (deduped across s1-a/s1-b) + att-uuid-2 = 2 (old excluded).
    expect(cc.attachmentCount).toBe(2);
    expect(cc.attachmentBytes).toBe(snapBytes * 2);

    // Total calls in 7d shape sessions:
    // s1: Bash max(51, 1)=51, Read=1, ccd_turn=1, vercel=1 => 54
    // s2: Bash=50 => 50
    // s3: Bash=50, ccd_turn=1 => 51
    // s4: Bash=46, Read=1 => 47
    // Total = 202 tool calls.
    // ccd_turn calls = 2 (2/202 = 0.99% < 1%), vercel calls = 1 (1/202 = 0.495% < 1%), stripe calls = 0.
    // rare is in 1/4 = 25% < 50% so NOT lowUse.
    const lowNames = cc.lowUseServers.map((s) => s.server);
    expect(lowNames).toEqual(["stripe", "vercel", "ccd_turn"]);
    expect(lowNames).not.toContain("rare");

    const stripe = cc.lowUseServers[0]!;
    expect(stripe).toMatchObject({
      server: "stripe",
      declaredTools: 2,
      sessionsPresent: 4,
      sessionShare: 1,
      calls: 0,
      callRate: 0,
      lowUse: true,
    });
    expect(stripe.schemaTokensPerTurn).toBeCloseTo(stripe.schemaBytesPerTurn / 4, 6);

    const finding = data7d.insights.findings.find((f) => f.id === "claude-schema-tax");
    expect(finding).toBeDefined();
    expect(finding).toMatchObject({ tool: "claude", kind: "lever", command: "/mcp" });
    expect(finding!.action).toContain("stripe");
    expect(finding!.action).toContain("vercel");

    const text = formatUsage(data7d);
    expect(text).toContain("Tool schemas");
    expect(text).toContain("Attachments");
    expect(text).toContain("Low-use MCP servers (Claude Code)");
    expect(text).toContain("stripe");

    // In 30d range, the 20d-old session and its attachment are included.
    const data30d = summarizeUsage(log, { now: NOW, range: "30d" });
    expect(data30d.insights.schemaTax.claude!.sessionsWithShape).toBe(5);
    expect(data30d.insights.schemaTax.claude!.attachmentCount).toBe(3);
  });

  it("supports incremental appends in UsageReader and isolates subagent files", async () => {
    const sources: LogSources = {
      claude: [join(root, "claude", "projects")],
      codex: [join(root, "codex", "sessions")],
      antigravity: [join(root, "antigravity", "brain")],
      claudeConfig: [],
    };
    await mkdir(join(root, "claude", "projects", "-proj", "parent-sess", "subagents"), { recursive: true });
    const mainFile = claudeFile("parent-sess.jsonl");
    const subFile = join(root, "claude", "projects", "-proj", "parent-sess", "subagents", "agent-1.jsonl");

    await writeFile(
      mainFile,
      lines(
        shapeLine({ sessionId: "parent-sess", ts: at(2 * HOUR), tools: [toolDef("Bash"), toolDef("mcp__unused__a")] }),
        claudeReply({ id: "m1", sessionId: "parent-sess", ts: at(2 * HOUR), tools: ["Bash"] }),
      ),
    );
    await writeFile(
      subFile,
      lines(
        shapeLine({ sessionId: "parent-sess", ts: at(HOUR), tools: [toolDef("Read")] }),
        claudeReply({ id: "m2", sessionId: "parent-sess", ts: at(HOUR), tools: ["Read"] }),
      ),
    );

    const reader = new UsageReader(sources);
    const first = summarizeUsage(await reader.read(NOW.getTime()), { now: NOW, range: "24h" });
    expect(first.insights.schemaTax.claude!.sessionsWithShape).toBe(2);
    expect(first.insights.schemaTax.claude!.attachmentCount).toBe(0);

    await appendFile(mainFile, lines(attachmentLine("parent-sess", at(30 * MIN), { type: "file", snapshot: "hello" }, "att-1")));
    const second = summarizeUsage(await reader.read(NOW.getTime()), { now: NOW, range: "24h" });
    expect(second.insights.schemaTax.claude!.attachmentCount).toBe(1);
    expect(second.insights.schemaTax.claude!.attachmentBytes).toBeGreaterThan(10);
  });

  it("only emits the lever finding when >= 3 shape sessions and avg unused share >= 50%", () => {
    const twoSessions = analyzeSchemaTax(
      [],
      [
        {
          session: "s1",
          hasShape: true,
          firstTs: NOW.getTime() - HOUR,
          lastTs: NOW.getTime() - HOUR,
          declaredTools: { Bash: 100, mcp__x__a: 200, mcp__x__b: 200 },
          systemBytes: 100,
          toolsUsed: { Bash: 1 },
          attachments: [],
        },
        {
          session: "s2",
          hasShape: true,
          firstTs: NOW.getTime() - HOUR,
          lastTs: NOW.getTime() - HOUR,
          declaredTools: { Bash: 100, mcp__x__a: 200, mcp__x__b: 200 },
          systemBytes: 100,
          toolsUsed: { Bash: 1 },
          attachments: [],
        },
      ],
    );
    expect(twoSessions.claude!.avgUnusedShare).toBeCloseTo(2 / 3, 6);
    expect(schemaTaxFinding(twoSessions)).toBeNull();

    const lowUnused = analyzeSchemaTax(
      [],
      ["s1", "s2", "s3"].map((session) => ({
        session,
        hasShape: true,
        firstTs: NOW.getTime() - HOUR,
        lastTs: NOW.getTime() - HOUR,
        declaredTools: { Bash: 100, Read: 100, Edit: 100 },
        systemBytes: 100,
        toolsUsed: { Bash: 1, Read: 1 },
        attachments: [],
      })),
    );
    expect(lowUnused.claude!.avgUnusedShare).toBeCloseTo(1 / 3, 6);
    expect(schemaTaxFinding(lowUnused)).toBeNull();
  });

  it("marks active MCP servers (>= 1% call rate) as non-low-use", () => {
    const summary = analyzeSchemaTax(
      [],
      ["s1", "s2", "s3"].map((session) => ({
        session,
        hasShape: true,
        firstTs: NOW.getTime() - HOUR,
        lastTs: NOW.getTime() - HOUR,
        declaredTools: { Bash: 100, mcp__active__run: 400, mcp__dead__noop: 400 },
        systemBytes: 0,
        toolsUsed: { Bash: 10, mcp__active__run: 1 },
        attachments: [],
      })),
    );
    const active = summary.claude!.mcpServers.find((s) => s.server === "active")!;
    const dead = summary.claude!.mcpServers.find((s) => s.server === "dead")!;
    expect(active.lowUse).toBe(false);
    expect(active.callRate).toBeCloseTo(3 / 33, 6);
    expect(dead.lowUse).toBe(true);
    expect(summary.claude!.lowUseServers.map((s) => s.server)).toEqual(["dead"]);
  });
});

describe("Antigravity Turn-1 baseline context & MCP calls", () => {
  it("computes median & p90 Turn-1 baseline context tokens and MCP call counts", async () => {
    const sources: LogSources = {
      claude: [join(root, "claude", "projects")],
      codex: [join(root, "codex", "sessions")],
      antigravity: [join(root, "antigravity", "brain")],
      claudeConfig: [],
    };
    for (const id of ["c1", "c2", "c3", "c4"]) {
      await mkdir(join(root, "antigravity", "brain", id, ".system_generated", "logs"), { recursive: true });
    }

    // Turn-1 contexts: 40k, 50k, 60k, 100k -> median = 55k, p90 = 88k.
    await writeFile(
      agFile("c1"),
      lines(
        agTurn(1, at(4 * HOUR), { input: 30_000, cacheRead: 10_000, tools: ["read_file", "mcp_vercel_list_projects"] }),
        agTurn(2, at(4 * HOUR - MIN), { input: 5_000, cacheRead: 40_000, tools: ["call_mcp_tool"] }),
      ),
    );
    await writeFile(
      agFile("c2"),
      lines(agTurn(1, at(3 * HOUR), { input: 50_000, cacheRead: 0, tools: ["run_command"] })),
    );
    await writeFile(
      agFile("c3"),
      lines(agTurn(1, at(2 * HOUR), { input: 20_000, cacheRead: 40_000 })),
    );
    await writeFile(
      agFile("c4"),
      lines(agTurn(1, at(HOUR), { input: 100_000, cacheRead: 0, tools: ["mcp_stripe_search"] })),
    );

    const log = await new UsageReader(sources).read(NOW.getTime());
    const data = summarizeUsage(log, { now: NOW, range: "24h" });
    const ag = data.insights.schemaTax.antigravity!;
    expect(ag).not.toBeNull();
    expect(ag.sessions).toBe(4);
    expect(ag.medianTurn1ContextTokens).toBe(55_000);
    expect(ag.p90Turn1ContextTokens).toBe(88_000);
    expect(ag.totalToolCalls).toBe(5);
    expect(ag.mcpCalls).toBe(3);
    expect(ag.mcpCallShare).toBeCloseTo(0.6, 6);
    expect(ag.sessionsWithMcpCalls).toBe(2);
    expect(ag.avgMcpCallsPerSession).toBeCloseTo(0.75, 6);
    expect(ag.medianMcpCallsPerSession).toBeCloseTo(0.5, 6);
    expect(ag.p90McpCallsPerSession).toBeCloseTo(1.7, 6);
    expect(ag.topMcpTools).toEqual([
      { name: "call_mcp_tool", calls: 1 },
      { name: "mcp_stripe_search", calls: 1 },
      { name: "mcp_vercel_list_projects", calls: 1 },
    ]);

    const text = formatUsage(data);
    expect(text).toContain("Turn-1 context 55k median · 88k p90 · 3 MCP calls");
  });
});

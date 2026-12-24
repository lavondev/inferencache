import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { appendFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createProxy } from "../src/proxy.ts";
import { Store } from "../src/store.ts";
import {
  claudePlanFrom,
  codexPlanFrom,
  detectClaudePlan,
  formatUsage,
  parsePlanUsd,
  setPlan,
  summarizeUsage,
  UsageReader,
  type LogSources,
  type UsageLog,
} from "../src/usage.ts";

// Fixture logs shaped like the lines Claude Code and Codex write. Times are relative to NOW, at noon today.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = new Date();
NOW.setHours(12, 0, 0, 0);
const at = (msBefore: number): string => new Date(NOW.getTime() - msBefore).toISOString();

let root: string;
const roots: string[] = [];

async function freshRoot(): Promise<LogSources> {
  root = await mkdtemp(join(tmpdir(), "inferencache-usage-"));
  roots.push(root);
  await mkdir(join(root, "claude", "projects", "-proj"), { recursive: true });
  await mkdir(join(root, "codex", "sessions", "2026", "12", "07"), { recursive: true });
  await mkdir(join(root, "antigravity", "brain"), { recursive: true });
  return {
    claude: [join(root, "claude", "projects")],
    codex: [join(root, "codex", "sessions")],
    antigravity: [join(root, "antigravity", "brain")],
    claudeConfig: [join(root, "claude", ".claude.json")],
  };
}

beforeEach(async () => {
  await freshRoot();
});

afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

interface Reply {
  id: string;
  ts: string;
  model?: string;
  input?: number;
  output?: number;
  read?: number;
  write5m?: number;
  write1h?: number;
  cwd?: string;
  session?: string;
}

function reply(r: Reply): string {
  const write5m = r.write5m ?? 0;
  const write1h = r.write1h ?? 0;
  return JSON.stringify({
    type: "assistant",
    timestamp: r.ts,
    sessionId: r.session ?? "session-1",
    cwd: r.cwd ?? "/home/me/proj",
    requestId: `req_${r.id}`,
    message: {
      id: r.id,
      model: r.model ?? "claude-opus-5-5",
      role: "assistant",
      content: [{ type: "text", text: "ok" }],
      usage: {
        input_tokens: r.input ?? 0,
        output_tokens: r.output ?? 0,
        cache_read_input_tokens: r.read ?? 0,
        cache_creation_input_tokens: write5m + write1h,
        cache_creation: { ephemeral_5m_input_tokens: write5m, ephemeral_1h_input_tokens: write1h },
      },
    },
  });
}

const claudeFile = (name = "session-1.jsonl"): string => join(root, "claude", "projects", "-proj", name);
const codexFile = (name = "rollout-a.jsonl"): string => join(root, "codex", "sessions", "2026", "12", "07", name);
const agFile = (convId = "conv-1", file = "transcript.jsonl"): string => join(root, "antigravity", "brain", convId, ".system_generated", "logs", file);
const lines = (...l: string[]): string => l.map((x) => `${x}\n`).join("");
const sources = (): LogSources => ({
  claude: [join(root, "claude", "projects")],
  codex: [join(root, "codex", "sessions")],
  antigravity: [join(root, "antigravity", "brain")],
  claudeConfig: [],
});

const ag = {
  turn: (step: number, ts: string, opts: { model?: string; input?: number; cacheRead?: number; output?: number; tools?: { name: string; args?: Record<string, string> }[] } = {}) =>
    JSON.stringify({
      step_index: step,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: ts,
      model: opts.model ?? "gemini-4-neon-high",
      input_tokens: opts.input ?? 0,
      cache_read_tokens: opts.cacheRead ?? 0,
      output_tokens: opts.output ?? 0,
      ...(opts.tools ? { tool_calls: opts.tools.map((t) => ({ name: t.name, args: t.args ?? {} })) } : {}),
    }),
  subagentResult: (step: number, ts: string, childId: string, workspacePath: string) =>
    JSON.stringify({
      step_index: step,
      source: "MODEL",
      type: "GENERIC",
      status: "DONE",
      created_at: ts,
      content: `Created the following subagent:\n${JSON.stringify({
        conversationId: childId,
        logAbsoluteUri: `file:///Users/me/.gemini/antigravity/brain/${childId}/.system_generated/logs/transcript.jsonl`,
        workspaceUris: [`file://${workspacePath}`],
      })}`,
    }),
};

const codex = {
  meta: (id: string, cwd = "/home/me/app") => JSON.stringify({ timestamp: at(3 * HOUR), type: "session_meta", payload: { id, cwd } }),
  turn: (model: string, cwd = "/home/me/app") => JSON.stringify({ timestamp: at(3 * HOUR), type: "turn_context", payload: { model, cwd } }),
  record: (ts: string, responseId: string, input: number, cached: number, output: number) =>
    JSON.stringify({ timestamp: ts, type: "token_usage_record", payload: { response_id: responseId, usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output } } }),
  count: (ts: string, total: { input: number; cached: number; output: number } | null, limits?: Record<string, unknown>) =>
    JSON.stringify({
      timestamp: ts,
      type: "event_msg",
      payload: {
        type: "token_count",
        info: total ? { total_token_usage: { input_tokens: total.input, cached_input_tokens: total.cached, output_tokens: total.output, total_tokens: total.input + total.output } } : null,
        ...(limits ? { rate_limits: limits } : {}),
      },
    }),
};

const limits = (plan: string, primary: { used: number; minutes: number; resetsAt: number }, secondary?: { used: number; minutes: number; resetsAt: number }) => ({
  limit_id: "codex",
  plan_type: plan,
  primary: { used_percent: primary.used, window_minutes: primary.minutes, resets_at: primary.resetsAt / 1000 },
  secondary: secondary ? { used_percent: secondary.used, window_minutes: secondary.minutes, resets_at: secondary.resetsAt / 1000 } : null,
});

describe("reading Claude Code logs", () => {
  it("counts a reply once, however many lines it is logged on, and prices it", async () => {
    // claude-opus-5-5: $4 per million input, $20 output, $0.20 cache read, $5 5-minute write, $8 1-hour write.
    const first = reply({ id: "msg_1", ts: at(2 * HOUR), input: 100_000, output: 50_000 });
    await writeFile(
      claudeFile(),
      lines(
        JSON.stringify({ type: "user", timestamp: at(2 * HOUR + MIN), message: { role: "user", content: "usage please" } }),
        first,
        first,
        first,
        reply({ id: "msg_2", ts: at(HOUR), read: 1_000_000, write5m: 100_000, write1h: 100_000 }),
        reply({ id: "msg_3", ts: at(HOUR), model: "<synthetic>", output: 10 }),
      ),
    );
    const log = await new UsageReader(sources()).read(NOW.getTime());
    expect(log.found).toEqual({ claude: true, codex: true, antigravity: true });
    expect(log.events).toHaveLength(2);
    expect(log.events[0]!.valueUsd).toBeCloseTo(0.4 + 1.0, 10);
    expect(log.events[1]!.usage).toEqual({ input: 0, output: 0, cacheRead: 1_000_000, cacheWrite5m: 100_000, cacheWrite1h: 100_000 });
    expect(log.events[1]!.valueUsd).toBeCloseTo(0.2 + 0.5 + 0.8, 10);
  });

  it("counts a reply copied into a resumed session's file once", async () => {
    const same = reply({ id: "msg_1", ts: at(HOUR), output: 1000 });
    await writeFile(claudeFile("a.jsonl"), lines(same));
    await writeFile(claudeFile("b.jsonl"), lines(same, reply({ id: "msg_2", ts: at(30 * MIN), output: 1000 })));
    const log = await new UsageReader(sources()).read(NOW.getTime());
    expect(log.events).toHaveLength(2);
  });

  it("reads only what was added, and waits for the last line to be whole", async () => {
    const reader = new UsageReader(sources());
    const second = reply({ id: "msg_2", ts: at(HOUR), output: 2000 });
    await writeFile(claudeFile(), lines(reply({ id: "msg_1", ts: at(2 * HOUR), output: 1000 })) + second.slice(0, 40));
    expect((await reader.read(NOW.getTime())).events).toHaveLength(1);

    await appendFile(claudeFile(), `${second.slice(40)}\n${reply({ id: "msg_3", ts: at(MIN), output: 3000 })}`);
    const log = await reader.read(NOW.getTime());
    expect(log.events.map((e) => e.usage.output)).toEqual([1000, 2000, 3000]);
  });

  it("counts a session under the folder it started in", async () => {
    await writeFile(
      claudeFile(),
      lines(reply({ id: "msg_1", ts: at(2 * HOUR), output: 10, cwd: "/home/me/proj" }), reply({ id: "msg_2", ts: at(HOUR), output: 10, cwd: "/home/me/proj/packages/cache" })),
    );
    const log = await new UsageReader(sources()).read(NOW.getTime());
    expect(log.events.map((e) => e.project)).toEqual(["/home/me/proj", "/home/me/proj"]);
  });

  it("leaves out logs older than the longest range", async () => {
    await writeFile(claudeFile(), lines(reply({ id: "msg_old", ts: at(100 * DAY), output: 10 }), reply({ id: "msg_new", ts: at(HOUR), output: 10 })));
    const log = await new UsageReader(sources()).read(NOW.getTime());
    expect(log.events).toHaveLength(1);
  });

  it("tracks shapeHash from api-request-shape and api-request lines onto Claude UsageEvents", async () => {
    await writeFile(
      claudeFile("a.jsonl"),
      lines(
        JSON.stringify({ type: "api-request-shape", sessionId: "session-1", shapeHash: "hash-v1", timestamp: at(2 * HOUR), shape: { system: 1000, tools: ["Read"] } }),
        JSON.stringify({ type: "api-request", sessionId: "session-1", shapeHash: "hash-v1", timestamp: at(2 * HOUR) }),
        reply({ id: "msg_1", ts: at(2 * HOUR), read: 50_000, output: 500 }),
        JSON.stringify({ type: "api-request", sessionId: "session-1", shapeHash: "hash-v2", timestamp: at(HOUR) }),
        reply({ id: "msg_2", ts: at(HOUR), write5m: 55_000, output: 500 }),
      ),
    );
    // A resumed copy without api-request-shape lines must not erase msg_1's shapeHash.
    await writeFile(claudeFile("b.jsonl"), lines(reply({ id: "msg_1", ts: at(2 * HOUR), read: 50_000, output: 500 })));
    const log = await new UsageReader(sources()).read(NOW.getTime());
    expect(log.events.map((e) => e.shapeHash)).toEqual(["hash-v1", "hash-v2"]);
  });
});

describe("reading Codex logs", () => {
  it("counts each response once from token_usage_record, priced with cached input apart", async () => {
    // gpt-5.4: $2.50 per million input, $0.25 cached, $15 output. OpenAI counts cached tokens inside input_tokens.
    const r1 = codex.record(at(2 * HOUR), "resp_1", 1_000_000, 600_000, 10_000);
    await writeFile(
      codexFile(),
      lines(codex.meta("thread-1"), codex.turn("gpt-5.4"), r1, r1, codex.turn("gpt-5.4-mini"), codex.record(at(HOUR), "resp_2", 1000, 0, 1000), codex.count(at(HOUR), { input: 1_001_000, cached: 600_000, output: 11_000 })),
    );
    const log = await new UsageReader(sources()).read(NOW.getTime());
    expect(log.events).toHaveLength(2);
    const [a, b] = log.events;
    expect(a).toMatchObject({ tool: "codex", model: "gpt-5.4", session: "thread-1", project: "/home/me/app" });
    expect(a!.usage).toEqual({ input: 400_000, output: 10_000, cacheRead: 600_000, cacheWrite5m: 0, cacheWrite1h: 0 });
    expect(a!.valueUsd).toBeCloseTo(1.0 + 0.15 + 0.15, 10);
    expect(b!.model).toBe("gpt-5.4-mini");
  });

  it("falls back to the running totals in older logs, skipping totals logged twice", async () => {
    await writeFile(
      codexFile(),
      lines(
        codex.meta("thread-1"),
        codex.turn("gpt-5.4"),
        codex.count(at(4 * HOUR), null, limits("plus", { used: 1, minutes: 300, resetsAt: NOW.getTime() + HOUR })),
        codex.count(at(3 * HOUR), { input: 100, cached: 0, output: 10 }),
        codex.count(at(3 * HOUR), { input: 100, cached: 0, output: 10 }),
        codex.count(at(2 * HOUR), { input: 300, cached: 100, output: 30 }),
        codex.count(at(HOUR), { input: 50, cached: 0, output: 5 }), // Started again.
      ),
    );
    const log = await new UsageReader(sources()).read(NOW.getTime());
    expect(log.events.map((e) => [e.usage.input, e.usage.cacheRead, e.usage.output])).toEqual([
      [100, 0, 10],
      [100, 100, 20],
      [50, 0, 5],
    ]);
    expect(log.codexLimits?.plan).toBe("plus");
  });

  it("keeps the latest limits across sessions", async () => {
    await writeFile(codexFile("rollout-a.jsonl"), lines(codex.count(at(5 * HOUR), null, limits("plus", { used: 10, minutes: 300, resetsAt: NOW.getTime() }))));
    await writeFile(codexFile("rollout-b.jsonl"), lines(codex.count(at(HOUR), null, limits("pro", { used: 20, minutes: 300, resetsAt: NOW.getTime() + HOUR }))));
    const log = await new UsageReader(sources()).read(NOW.getTime());
    expect(log.codexLimits).toMatchObject({ plan: "pro", primary: { usedPercent: 20, windowMinutes: 300, resetsAt: NOW.getTime() + HOUR } });
  });

  it("says when a tool's logs aren't there", async () => {
    const log = await new UsageReader({ claude: [join(root, "nope")], codex: [join(root, "codex", "sessions")], antigravity: [join(root, "no-ag")], claudeConfig: [] }).read(NOW.getTime());
    expect(log.found).toEqual({ claude: false, codex: true, antigravity: false });
    const data = summarizeUsage(log, { now: NOW, home: root });
    expect(data.tools[0]).toMatchObject({ tool: "claude", found: false, dirs: ["~/nope"] });
    expect(data.tools[2]).toMatchObject({ tool: "antigravity", found: false, dirs: ["~/no-ag"] });
  });
});

describe("reading Antigravity logs", () => {
  it("reads transcript.jsonl (skipping transcript_full.jsonl), prices Gemini tokens disjoint from cacheRead, and links subagents", async () => {
    await mkdir(join(root, "antigravity", "brain", "conv-main", ".system_generated", "logs"), { recursive: true });
    await mkdir(join(root, "antigravity", "brain", "conv-child", ".system_generated", "logs"), { recursive: true });
    const mainLog = lines(
      ag.turn(1, at(2 * HOUR), {
        model: "gemini-4-neon-high",
        input: 100_000,
        cacheRead: 0,
        output: 10_000,
        tools: [{ name: "invoke_subagent", args: { TypeName: '"browser"' } }],
      }),
      ag.subagentResult(2, at(2 * HOUR - MIN), "conv-child", "/home/me/inferencache"),
      ag.turn(3, at(HOUR), {
        model: "gemini-4-neon-high",
        input: 10_000,
        cacheRead: 100_000,
        output: 5_000,
        tools: [{ name: "read_file", args: { Path: '"/home/me/inferencache/STATUS.md"' } }],
      }),
    );
    await writeFile(agFile("conv-main", "transcript.jsonl"), mainLog);
    // transcript_full.jsonl must be ignored so events aren't double-counted.
    await writeFile(agFile("conv-main", "transcript_full.jsonl"), mainLog);
    await writeFile(
      agFile("conv-child", "transcript.jsonl"),
      lines(ag.turn(1, at(HOUR + 30 * MIN), { model: "gemini-3.8-flash", input: 50_000, cacheRead: 20_000, output: 2_000 })),
    );

    const log = await new UsageReader(sources()).read(NOW.getTime());
    expect(log.events).toHaveLength(3);
    const [t1, child, t3] = log.events;
    // gemini-4-neon: $3/M input, $0.15/M cacheRead, $15/M output.
    expect(t1).toMatchObject({ tool: "antigravity", session: "conv-main", project: "/home/me/inferencache", tools: ["invoke_subagent"] });
    expect(t1!.usage).toEqual({ input: 100_000, output: 10_000, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 });
    expect(t1!.valueUsd).toBeCloseTo(0.3 + 0.15, 10);
    // Child conversation is marked as subagent and inherits parent workspace.
    expect(child).toMatchObject({ tool: "antigravity", session: "conv-child", isSubagent: true, parentSession: "conv-main", project: "/home/me/inferencache" });
    expect(t3!.usage).toEqual({ input: 10_000, output: 5_000, cacheRead: 100_000, cacheWrite5m: 0, cacheWrite1h: 0 });
    expect(t3!.valueUsd).toBeCloseTo(0.03 + 0.015 + 0.075, 10);
  });

  it("infers project from tool_calls file paths when workspaceUris is absent, ignoring .gemini paths", async () => {
    await mkdir(join(root, "antigravity", "brain", "conv-paths", ".system_generated", "logs"), { recursive: true });
    await writeFile(
      agFile("conv-paths"),
      lines(
        ag.turn(1, at(HOUR), {
          input: 5_000,
          output: 500,
          tools: [
            { name: "read_file", args: { Path: '"/Users/dev/.gemini/antigravity/skill/SKILL.md"' } },
            { name: "read_file", args: { Path: '"/Users/dev/repos/my-app/src/index.ts"' } },
            { name: "read_file", args: { Path: '"/Users/dev/repos/my-app/package.json"' } },
          ],
        }),
      ),
    );
    const log = await new UsageReader(sources()).read(NOW.getTime());
    expect(log.events[0]!.project).toBe("/Users/dev/repos/my-app");
  });
});

function logOf(events: UsageLog["events"], codexLimits: UsageLog["codexLimits"] = null): UsageLog {
  return {
    events,
    codexLimits,
    found: { claude: true, codex: true, antigravity: true },
    dirs: { claude: ["/c"], codex: ["/x"], antigravity: ["/a"] },
    files: { claude: 1, codex: 1, antigravity: 1 },
    sources: { claude: ["/c"], codex: ["/x"], antigravity: ["/a"], claudeConfig: [] },
  };
}

const ev = (tool: "claude" | "codex" | "antigravity", msBefore: number, valueUsd: number, extra: Partial<UsageLog["events"][number]> = {}): UsageLog["events"][number] => ({
  tool,
  ts: NOW.getTime() - msBefore,
  model: tool === "claude" ? "claude-opus-5-5" : tool === "codex" ? "gpt-5.4" : "gemini-4-neon-high",
  usage: { input: 0, output: 1000, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 },
  valueUsd,
  session: "s",
  project: "/home/me/proj",
  ...extra,
});

describe("summarizing", () => {
  it("sets the last 30 days' value beside the plan's price", () => {
    const log = logOf([ev("claude", 40 * DAY, 500), ev("claude", 10 * DAY, 300), ev("claude", HOUR, 100), ev("codex", 2 * DAY, 5)]);
    const data = summarizeUsage(log, { now: NOW, range: "7d", plans: { claude: { name: "Max 5x", monthlyUsd: 100, source: "detected" } } });
    const [claude, codexTool] = data.tools;
    expect(claude!.totals.valueUsd).toBe(100);
    expect(claude!.last30Usd).toBe(400);
    expect(claude!.multiple).toBe(4);
    expect(claude!.since).toBeNull();
    expect(codexTool!.plan).toBeNull();
    expect(codexTool!.multiple).toBeNull();
  });

  it("says the 30 days are short when the log starts later", () => {
    const data = summarizeUsage(logOf([ev("claude", 3 * DAY, 10)]), { now: NOW, plans: { claude: setPlan(20) } });
    expect(data.tools[0]!.since).toBe(NOW.getTime() - 3 * DAY);
    expect(data.tools[0]!.plan).toEqual({ name: "Your plan", monthlyUsd: 20, source: "set" });
  });

  it("works out the pace of Codex's limits and what the whole limit is worth", () => {
    const fiveHour = { used: 40, minutes: 300, resetsAt: NOW.getTime() + HOUR }; // Started 4 hours ago: 80% gone.
    const weekly = { used: 60, minutes: 7 * 24 * 60, resetsAt: NOW.getTime() + 5 * DAY }; // Started 2 days ago: 2/7 gone.
    const snap = { ts: NOW.getTime(), plan: "plus", primary: null, secondary: null };
    const log = logOf([ev("codex", 3 * DAY, 100), ev("codex", DAY, 6), ev("codex", 2 * HOUR, 2)], {
      ...snap,
      primary: { usedPercent: fiveHour.used, windowMinutes: fiveHour.minutes, resetsAt: fiveHour.resetsAt },
      secondary: { usedPercent: weekly.used, windowMinutes: weekly.minutes, resetsAt: weekly.resetsAt },
    });
    const codexTool = summarizeUsage(log, { now: NOW }).tools[1]!;
    expect(codexTool.plan).toEqual({ name: "Plus", monthlyUsd: 20, source: "detected" });
    const [five, week] = codexTool.windows;
    expect(five).toMatchObject({ label: "5-hour limit", kind: "reported", open: true, usedPercent: 40, limitAt: null, valueUsd: 2 });
    expect(five!.elapsedPercent).toBeCloseTo(80, 6);
    expect(five!.projectedPercent).toBeCloseTo(50, 6);
    expect(five!.fullValueUsd).toBeCloseTo(5, 6);
    expect(week).toMatchObject({ label: "Weekly limit", usedPercent: 60, valueUsd: 8 });
    expect(week!.projectedPercent).toBeCloseTo(210, 6);
    // 60% in 2 days runs out after another 40/60 × 2 days.
    expect(week!.limitAt).toBe(NOW.getTime() + (2 / 3) * 2 * DAY);
  });

  it("shows a Codex window that reset since the last log as unused", () => {
    const log = logOf([], { ts: NOW.getTime() - 6 * HOUR, plan: "pro", primary: { usedPercent: 90, windowMinutes: 300, resetsAt: NOW.getTime() - HOUR }, secondary: null });
    const [five] = summarizeUsage(log, { now: NOW }).tools[1]!.windows;
    expect(five).toMatchObject({ open: false, usedPercent: 0, resetsAt: null });
  });

  it("estimates Claude Code's 5-hour window and compares it with the biggest one", () => {
    const hourStart = (ms: number): number => {
      const d = new Date(NOW.getTime() - ms);
      d.setMinutes(0, 0, 0);
      return d.getTime();
    };
    const log = logOf([
      ev("claude", 30 * HOUR, 5),
      ev("claude", 7 * HOUR + 10 * MIN, 30),
      ev("claude", 6 * HOUR, 20),
      ev("claude", HOUR + 20 * MIN, 8),
      ev("claude", 20 * MIN, 4),
    ]);
    const [window] = summarizeUsage(log, { now: NOW }).tools[0]!.windows;
    expect(window).toMatchObject({ label: "5-hour window", kind: "estimated", open: true, valueUsd: 12, peakValueUsd: 50, usedPercent: null });
    expect(window!.start).toBe(hourStart(HOUR + 20 * MIN));
    expect(window!.resetsAt).toBe(window!.start! + 5 * HOUR);
    expect(window!.burnUsdPerHour).toBeCloseTo(12 / (80 / 60), 6);

    const idle = summarizeUsage(logOf([ev("claude", 6 * HOUR, 20)]), { now: NOW }).tools[0]!.windows[0];
    expect(idle).toMatchObject({ open: false, valueUsd: 0, peakValueUsd: 20 });
  });

  it("charts each day and lists projects and models by value", () => {
    const log = logOf([
      ev("claude", 2 * DAY, 10, { project: "/home/me/a", session: "s1" }),
      ev("claude", 2 * DAY, 5, { project: "/home/me/a", session: "s2" }),
      ev("claude", HOUR, 1, { project: "/home/me/b", model: "claude-sonnet-5-5" }),
      ev("codex", HOUR, 3, { project: "/home/me/a" }),
      ev("codex", HOUR, 0, { model: "mystery-model", valueUsd: null }),
    ]);
    const data = summarizeUsage(log, { now: NOW, range: "7d", home: "/home/me" });
    expect(data.timeline.unit).toBe("day");
    expect(data.timeline.buckets).toHaveLength(7);
    const sum = data.timeline.buckets.reduce((a, b) => a + b.claudeUsd + b.codexUsd + b.antigravityUsd, 0);
    expect(sum).toBe(19);
    expect(data.timeline.buckets[6]).toMatchObject({ claudeUsd: 1, codexUsd: 3, antigravityUsd: 0 });
    expect(data.byProject[0]).toMatchObject({ tool: "claude", project: "~/a", sessions: 2, events: 2, valueUsd: 15 });
    expect(data.byProject.map((p) => `${p.tool}:${p.project}`)).toEqual(["claude:~/a", "codex:~/a", "claude:~/b", "codex:~/proj"]);
    expect(data.byModel.find((m) => m.model === "mystery-model")).toMatchObject({ priced: false, valueUsd: 0 });
    expect(data.tools[1]!.totals.unpricedEvents).toBe(1);
  });

  it("detects warm cache breaks (excluding cold->cold retries and compactions), attributes tool-call bloat, tracks subagents and session growth curves", () => {
    const events = [
      // Turn 1: cold start at 40k context, calls run_command
      ev("antigravity", 60 * MIN, 0.135, {
        session: "s-main",
        usage: { input: 40_000, cacheRead: 0, output: 1_000, cacheWrite5m: 0, cacheWrite1h: 0 },
        tools: ["run_command"],
      }),
      // Turn 2: warm hit (40k cached + 25k new from run_command = 65k total), calls run_command again
      ev("antigravity", 55 * MIN, 0.096, {
        session: "s-main",
        usage: { input: 25_000, cacheRead: 40_000, output: 1_000, cacheWrite5m: 0, cacheWrite1h: 0 },
        tools: ["run_command"],
      }),
      // Turn 3: warm->cold cache break #1! Context grew to 90k (25k from run_command), cacheRead dropped to 5k after 15m gap
      ev("antigravity", 40 * MIN, 0.27075, {
        session: "s-main",
        usage: { input: 85_000, cacheRead: 5_000, output: 1_000, cacheWrite5m: 0, cacheWrite1h: 0 },
      }),
      // Turn 3b: cold->cold retry at 90k (prev Turn 3 had only 5k/90k cached) — must NOT count as a break
      ev("antigravity", 38 * MIN, 0.2793, {
        session: "s-main",
        usage: { input: 88_000, cacheRead: 2_000, output: 1_000, cacheWrite5m: 0, cacheWrite1h: 0 },
      }),
      // Turn 3c: re-warmed at 90k (85k cached >= 45k), calls run_command
      ev("antigravity", 35 * MIN, 0.04275, {
        session: "s-main",
        usage: { input: 5_000, cacheRead: 85_000, output: 1_000, cacheWrite5m: 0, cacheWrite1h: 0 },
        tools: ["run_command"],
      }),
      // Turn 4: warm->cold cache break #2 at 110k context (20k added by run_command) after 15m gap
      ev("antigravity", 20 * MIN, 0.345, {
        session: "s-main",
        usage: { input: 110_000, cacheRead: 0, output: 1_000, cacheWrite5m: 0, cacheWrite1h: 0 },
      }),
      // Turn 5: intentional /compact down to 15k — must NOT count as a cache break
      ev("antigravity", 15 * MIN, 0.06, {
        session: "s-main",
        usage: { input: 15_000, cacheRead: 0, output: 1_000, cacheWrite5m: 0, cacheWrite1h: 0 },
      }),
      // Subagent turns (5 turns worth $0.50 total)
      ...Array.from({ length: 5 }, (_, i) =>
        ev("antigravity", (10 - i) * MIN, 0.1, {
          session: "s-sub",
          isSubagent: true,
          parentSession: "s-main",
          usage: { input: 5_000, cacheRead: 15_000, output: 1_000, cacheWrite5m: 0, cacheWrite1h: 0 },
        }),
      ),
    ];
    const data = summarizeUsage(logOf(events), { now: NOW, range: "24h" });
    const health = data.insights.cacheHealth.find((c) => c.tool === "antigravity")!;
    expect(health.breaks).toBe(2);
    expect(health.breakCostUsd).toBeGreaterThan(0.3);

    const forensics = data.insights.cacheForensics.find((c) => c.tool === "antigravity")!;
    expect(forensics.breaks).toBe(2);
    expect(forensics.idleTtl.count).toBe(2);
    expect(forensics.activeMiss.count).toBe(0);
    expect(forensics.medianGapMs).toBe(15 * MIN);
    expect(forensics.p90GapMs).toBe(15 * MIN);
    expect(forensics.worstBreak).toMatchObject({ session: "s-main", cause: "idle_ttl", prevCtx: 90_000, gapMs: 15 * MIN });

    const bloat = data.insights.toolBloat.find((b) => b.tool === "antigravity" && b.name === "run_command")!;
    expect(bloat).toMatchObject({ calls: 3, addedTokens: 70_000 });

    const sub = data.insights.subagents.find((s) => s.tool === "antigravity")!;
    expect(sub).toMatchObject({ sessions: 1, events: 5 });
    expect(sub.valueUsd).toBeCloseTo(0.5, 6);

    const mainSess = data.insights.sessions.find((s) => s.session === "s-main")!;
    expect(mainSess).toMatchObject({ startContext: 40_000, peakContext: 110_000, cacheBreaks: 2, isSubagent: false });
    expect(mainSess.growthCurve).toEqual([40_000, 65_000, 90_000, 90_000, 90_000, 110_000, 15_000]);

    const ids = data.insights.findings.map((f) => f.id);
    expect(ids).toContain("antigravity-cache-breaks");
    expect(ids).toContain("antigravity-tool-bloat");
    expect(ids).toContain("antigravity-subagents");

    const text = formatUsage(data);
    expect(text).toContain("Prompt cache");
    expect(text).toContain("2 cache breaks");
    expect(text).toContain("idle ≥5m");
    expect(text).toContain("gap median 15m");
    expect(text).toContain("Context growth by tool call");
    expect(text).toContain("run_command");
  });

  it("counts a session's active time without the time away", () => {
    // Replies 10 minutes apart, then the session is picked up again days later for another 5 minutes.
    const events = [6 * 24 * HOUR, 6 * 24 * HOUR - 10 * MIN, 6 * 24 * HOUR - 25 * MIN, 5 * MIN, 0].map((ago) => ev("claude", ago, 1, { session: "s-resumed" }));
    const s = summarizeUsage(logOf(events), { now: NOW, range: "7d" }).insights.sessions.find((x) => x.session === "s-resumed")!;
    expect(s.end - s.start).toBe(6 * 24 * HOUR);
    expect(s.activeMs).toBe(30 * MIN);
  });

  it("prints a terminal report", () => {
    const log = logOf([ev("claude", HOUR, 12.5, { session: "s1" })]);
    const text = formatUsage(summarizeUsage(log, { now: NOW, plans: { claude: { name: "Pro", monthlyUsd: 20, source: "detected" } } }));
    expect(text).toContain("Worth          $12.50 across 1 session and 1 reply");
    expect(text).toContain("Plan           Pro, $20/month list price");
    expect(text).toContain("Run /usage in Claude Code");
    expect(text).toContain("Codex");
    expect(text).toContain("Antigravity");
    expect(text).toContain("nothing in the last 7 days");
  });
});

describe("plans", () => {
  it("reads the plan from Claude Code's account details", () => {
    expect(claudePlanFrom({ organizationType: "claude_pro", emailAddress: "someone@example.com" })).toEqual({ name: "Pro", monthlyUsd: 20, source: "detected" });
    expect(claudePlanFrom({ organizationType: "claude_max", organizationRateLimitTier: "default_claude_max_20x" })).toMatchObject({ name: "Max 20x", monthlyUsd: 200 });
    expect(claudePlanFrom({ organizationType: "claude_max", userRateLimitTier: "default_claude_max_5x" })).toMatchObject({ name: "Max 5x", monthlyUsd: 100 });
    expect(claudePlanFrom({ organizationType: "claude_team" })).toMatchObject({ name: "Team", monthlyUsd: null });
    expect(claudePlanFrom({ organizationType: "api" })).toBeNull();
    expect(claudePlanFrom(null)).toBeNull();
  });

  it("reads the plan Codex reports", () => {
    expect(codexPlanFrom("plus")).toMatchObject({ name: "Plus", monthlyUsd: 20 });
    expect(codexPlanFrom("pro")).toMatchObject({ name: "Pro", monthlyUsd: 200 });
    expect(codexPlanFrom("business")).toMatchObject({ name: "Business", monthlyUsd: null });
    expect(codexPlanFrom(null)).toBeNull();
  });

  it("parses a plan price", () => {
    expect(parsePlanUsd("200")).toBe(200);
    expect(parsePlanUsd("$100")).toBe(100);
    expect(parsePlanUsd("17.5")).toBe(17.5);
    expect(parsePlanUsd("lots")).toBeNull();
    expect(parsePlanUsd("-5")).toBeNull();
    expect(parsePlanUsd(undefined)).toBeNull();
  });
});

describe("the dashboard's usage endpoint", () => {
  it("answers with the logs in the folders it was given", async () => {
    const given = await freshRoot();
    await writeFile(claudeFile(), lines(reply({ id: "msg_1", ts: new Date(Date.now() - HOUR).toISOString(), output: 1_000_000 })));
    await writeFile(join(root, "claude", ".claude.json"), JSON.stringify({ oauthAccount: { organizationType: "claude_max", organizationRateLimitTier: "default_claude_max_5x" } }));
    const store = new Store(":memory:");
    const server = createProxy({ store, usage: { sources: given, codexPlanUsd: 25, antigravityPlanUsd: 20 } });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const base = `http://localhost:${(server.address() as AddressInfo).port}`;
      const res = await fetch(`${base}/_inferencache/usage?range=24h`);
      expect(res.status).toBe(200);
      const data = (await res.json()) as ReturnType<typeof summarizeUsage>;
      expect(data.mode).toBe("subscriptions");
      expect(data.range.key).toBe("24h");
      expect(data.tools[0]).toMatchObject({ tool: "claude", plan: { name: "Max 5x", monthlyUsd: 100 }, totals: { events: 1, valueUsd: 20 } });
      expect(data.tools[1]).toMatchObject({ tool: "codex", plan: { name: "Your plan", monthlyUsd: 25, source: "set" } });
      expect(data.tools[2]).toMatchObject({ tool: "antigravity", plan: { name: "Your plan", monthlyUsd: 20, source: "set" } });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    }
  });
});

describe("local log reader security hardening", () => {
  it("ignores symlinked JSONL files, symlinked log directories, and symlinked ~/.claude.json", async () => {
    const given = await freshRoot();
    const externalDir = join(root, "outside");
    await mkdir(externalDir, { recursive: true });
    const outsideLog = join(externalDir, "secret.jsonl");
    const outsideConfig = join(externalDir, "claude.json");
    await writeFile(outsideLog, lines(reply({ id: "msg_sym", ts: new Date(NOW.getTime() - HOUR).toISOString(), output: 1_000 })));
    await writeFile(
      outsideConfig,
      JSON.stringify({ oauthAccount: { organizationType: "claude_max", organizationRateLimitTier: "default_claude_max_5x" } }),
    );

    await symlink(outsideLog, join(root, "claude", "projects", "-proj", "link.jsonl"));
    await symlink(externalDir, join(root, "claude", "projects", "-linked-dir"));
    const linkedConfig = join(root, "claude", ".claude-link.json");
    await symlink(outsideConfig, linkedConfig);

    const log = await new UsageReader(given).read(NOW.getTime());
    expect(log.events).toHaveLength(0);
    expect(await detectClaudePlan([linkedConfig])).toBeNull();
  });

  it("skips oversized single JSONL lines (>16 MiB) and continues parsing subsequent valid lines", async () => {
    const given = await freshRoot();
    const hugeLine = `${"x".repeat(17 * 1024 * 1024)}\n`;
    const validLine = `${reply({ id: "msg_after_huge", ts: new Date(NOW.getTime() - HOUR).toISOString(), output: 500 })}\n`;
    await writeFile(claudeFile("huge.jsonl"), hugeLine + validLine);

    const log = await new UsageReader(given).read(NOW.getTime());
    expect(log.events).toHaveLength(1);
    expect(log.events[0]!.usage.output).toBe(500);
  });
});

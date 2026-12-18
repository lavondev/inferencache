import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  analyzeBranches,
  analyzeHotFiles,
  analyzeWaitTime,
  formatDuration,
  isExcludedFilePath,
  normalizeFilePath,
  parseAntigravityStepDurationMs,
  waitTimeFindings,
} from "../src/diagnostics/workflow-metrics.ts";
import { modelName } from "../src/usage-insights.ts";
import { formatUsage, shortPath, summarizeUsage, TOOL_NAMES, UsageReader, type LogSources, type UsageEvent, type UsageLog } from "../src/usage.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = new Date("2026-12-10T18:00:00.000Z");
const isoAt = (msBefore: number): string => new Date(NOW.getTime() - msBefore).toISOString();

const makeEvent = (over: Partial<UsageEvent> = {}): UsageEvent => ({
  tool: "claude",
  ts: NOW.getTime() - MIN,
  model: "claude-opus-5-5",
  usage: { input: 1000, output: 200, cacheRead: 5000, cacheWrite5m: 0, cacheWrite1h: 0 },
  valueUsd: 0.1,
  session: "s-1",
  project: "/Users/dev/repo",
  ...over,
});

const logOf = (events: UsageEvent[]): UsageLog => ({
  events,
  codexLimits: null,
  found: { claude: true, codex: false, antigravity: true },
  dirs: { claude: ["~/.claude/projects"], codex: [], antigravity: ["~/.gemini/antigravity/brain"] },
  files: { claude: 1, codex: 0, antigravity: 1 },
  sources: { claude: [], codex: [], antigravity: [], claudeConfig: [] },
});

describe("workflow-metrics helpers", () => {
  it("parses Antigravity Created At -> Completed At headers strictly from the start of content", () => {
    const valid = parseAntigravityStepDurationMs(
      "Created At: 2026-12-10T17:16:34-05:00\nCompleted At: 2026-12-10T17:16:36.500-05:00\nOutput: ok",
    );
    expect(valid).not.toBeNull();
    expect(valid!.durationMs).toBe(2500);

    const crlf = parseAntigravityStepDurationMs("Created At: 2026-12-10T22:00:00Z\r\nCompleted At: 2026-12-10T22:00:04Z\r\n");
    expect(crlf?.durationMs).toBe(4000);

    // Must NOT match Created At buried inside file contents read by a tool.
    expect(
      parseAntigravityStepDurationMs("File contents:\nCreated At: 2026-12-10T22:00:00Z\nCompleted At: 2026-12-10T22:00:10Z"),
    ).toBeNull();

    // Missing Completed At or inverted timestamps are ignored.
    expect(parseAntigravityStepDurationMs("Created At: 2026-12-10T22:00:00Z\nRunning...")).toBeNull();
    expect(parseAntigravityStepDurationMs("Created At: 2026-12-10T22:00:10Z\nCompleted At: 2026-12-10T22:00:05Z")).toBeNull();
  });

  it("filters internal agent/temp paths and normalizes workspace paths", () => {
    expect(isExcludedFilePath("/Users/dev/.gemini/antigravity/brain/abc/task.md")).toBe(true);
    expect(isExcludedFilePath("/Users/dev/.claude/projects/foo/session.jsonl")).toBe(true);
    expect(isExcludedFilePath("/Users/dev/.ssh/id_ed25519")).toBe(true);
    expect(isExcludedFilePath("/Users/dev/.aws/credentials")).toBe(true);
    expect(isExcludedFilePath("/Users/dev/repo/.env")).toBe(true);
    expect(isExcludedFilePath("/Users/dev/repo/.env.local")).toBe(true);
    expect(isExcludedFilePath("/Users/dev/repo/tls/server.key")).toBe(true);
    expect(isExcludedFilePath("/Users/dev/repo/.env.example")).toBe(false);
    expect(isExcludedFilePath("/tmp/scratch.txt")).toBe(true);
    expect(isExcludedFilePath("/private/tmp/shot.png")).toBe(true);
    expect(isExcludedFilePath("/Users/dev/repo/")).toBe(true);
    expect(isExcludedFilePath("/Users/dev/repo/src/index.ts")).toBe(false);

    expect(normalizeFilePath("/Users/dev/repo/src/../src/index.ts")).toBe("/Users/dev/repo/src/index.ts");
    expect(normalizeFilePath("/Users/dev/repo/../../../tmp/secret.txt")).toBeNull();
    expect(normalizeFilePath("src/index.ts", "/Users/dev/repo")).toBe("/Users/dev/repo/src/index.ts");
    expect(normalizeFilePath("file:///Users/dev/repo/a.ts")).toBeNull();
  });

  it("formats durations concisely", () => {
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(450)).toBe("450ms");
    expect(formatDuration(15_000)).toBe("15s");
    expect(formatDuration(95_000)).toBe("1m 35s");
    expect(formatDuration(45 * MIN)).toBe("45m");
    expect(formatDuration(2 * HOUR)).toBe("2h");
    expect(formatDuration(474.7 * MIN)).toBe("7h 55m");
  });
});

describe("F-14 wait-time aggregation and findings", () => {
  it("sums thinkingMs, toolStreamMs, and toolExecMs per tool, by model, and per session", () => {
    const events: UsageEvent[] = [
      makeEvent({ tool: "claude", session: "c1", model: "claude-opus-5-5", thinkingMs: 25 * MIN, toolStreamMs: 5 * MIN, valueUsd: 4 }),
      makeEvent({ tool: "claude", session: "c1", model: "claude-sonnet-5-5", thinkingMs: 10 * MIN, toolStreamMs: 0, valueUsd: 1 }),
      makeEvent({ tool: "claude", session: "c2", model: "claude-opus-5-5", thinkingMs: 100 * MIN, toolStreamMs: 10 * MIN, valueUsd: 8 }),
      makeEvent({ tool: "antigravity", session: "a1", model: "gemini-4-neon-high", thinkingMs: 20 * MIN, toolExecMs: 15 * MIN, valueUsd: 3 }),
      makeEvent({ tool: "codex", session: "x1", model: "gpt-5.4", valueUsd: 2 }),
    ];

    const wt = analyzeWaitTime(events, (p) => p);
    expect(wt.thinkingMs).toBe(155 * MIN);
    expect(wt.toolStreamMs).toBe(15 * MIN);
    expect(wt.toolExecMs).toBe(15 * MIN);
    expect(wt.totalMs).toBe(185 * MIN);

    expect(wt.byTool).toEqual([
      { tool: "claude", thinkingMs: 135 * MIN, toolStreamMs: 15 * MIN, toolExecMs: 0, totalMs: 150 * MIN, timedEvents: 3 },
      { tool: "antigravity", thinkingMs: 20 * MIN, toolStreamMs: 0, toolExecMs: 15 * MIN, totalMs: 35 * MIN, timedEvents: 1 },
    ]);
    expect(wt.byModel[0]).toMatchObject({ tool: "claude", model: "claude-opus-5-5", totalMs: 140 * MIN, timedEvents: 2 });
    expect(wt.topSessions[0]).toMatchObject({ tool: "claude", session: "c2", model: "claude-opus-5-5", totalMs: 110 * MIN });
    expect(wt.topSessions[1]).toMatchObject({ tool: "claude", session: "c1", model: "claude-opus-5-5", totalMs: 40 * MIN });

    const findings = waitTimeFindings(wt, TOOL_NAMES, modelName);
    const claudeFinding = findings.find((f) => f.id === "claude-wait-time");
    const agFinding = findings.find((f) => f.id === "antigravity-wait-time");
    expect(claudeFinding).toMatchObject({ kind: "lever", tool: "claude", figure: "2.5h" });
    expect(claudeFinding!.action).toBeTruthy();
    expect(agFinding).toMatchObject({ kind: "info", tool: "antigravity", figure: "35m", action: null });
  });

  it("emits no finding below 30 minutes and emits combined info finding when tools cross 30m together", () => {
    const under = analyzeWaitTime([makeEvent({ thinkingMs: 29 * MIN })], (p) => p);
    expect(waitTimeFindings(under, TOOL_NAMES, modelName)).toEqual([]);

    const split = analyzeWaitTime(
      [
        makeEvent({ tool: "claude", session: "c1", thinkingMs: 20 * MIN }),
        makeEvent({ tool: "antigravity", session: "a1", model: "gemini-4-neon-high", thinkingMs: 12 * MIN, toolExecMs: 3 * MIN }),
      ],
      (p) => p,
    );
    const findings = waitTimeFindings(split, TOOL_NAMES, modelName);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: "info", figure: "35m", action: null });
  });
});

describe("F-15 branch attribution and hot files", () => {
  it("groups sessions, events, tokens, thinkingMs, and valueUsd by gitBranch, sorted descending and capped at 15", () => {
    const events: UsageEvent[] = [];
    for (let i = 0; i < 18; i++) {
      events.push(
        makeEvent({
          session: `s-${i}`,
          gitBranch: `feat/branch-${i}`,
          valueUsd: i + 1,
          thinkingMs: (i + 1) * 1000,
          usage: { input: 100, output: 50, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 },
        }),
      );
    }
    // Add a second turn to feat/branch-17 in same session, plus a branch switch in same session, plus non-branch event.
    events.push(
      makeEvent({ session: "s-17", gitBranch: "feat/branch-17", valueUsd: 2, thinkingMs: 500 }),
      makeEvent({ session: "s-17", gitBranch: "main", valueUsd: 50, thinkingMs: 2000 }),
      makeEvent({ tool: "antigravity", session: "ag-1", valueUsd: 999 }),
    );

    const branches = analyzeBranches(events);
    expect(branches).toHaveLength(15);
    expect(branches[0]).toMatchObject({ branch: "main", sessions: 1, events: 1, valueUsd: 50, thinkingMs: 2000 });
    expect(branches[1]).toMatchObject({ branch: "feat/branch-17", sessions: 1, events: 2, valueUsd: 20, thinkingMs: 18500 });
    expect(branches.some((b) => b.branch === "feat/branch-0")).toBe(false);
  });

  it("ranks top 15 workspace hot files across Claude Code and Antigravity, excluding internal/temp paths", () => {
    const events: UsageEvent[] = [
      makeEvent({
        tool: "claude",
        session: "c1",
        project: "/Users/dev/repo",
        fileTouches: [
          { path: "/Users/dev/repo/src/usage.ts", op: "read" },
          { path: "/Users/dev/repo/src/usage.ts", op: "write" },
          { path: "/Users/dev/.claude/projects/x/sess.jsonl", op: "read" },
          { path: "/tmp/debug.log", op: "write" },
        ],
      }),
      makeEvent({
        tool: "antigravity",
        session: "a1",
        project: "/Users/dev/repo",
        fileTouches: [
          { path: "/Users/dev/repo/src/usage.ts", op: "read" },
          { path: "/Users/dev/.gemini/antigravity/brain/1/task.md", op: "write" },
          { path: "/private/tmp/capture.png", op: "read" },
        ],
      }),
    ];
    for (let i = 0; i < 16; i++) {
      events.push(
        makeEvent({
          tool: "claude",
          session: `c-extra-${i}`,
          fileTouches: [{ path: `/Users/dev/repo/src/mod-${i}.ts`, op: "read" }],
        }),
      );
    }

    const hot = analyzeHotFiles(events, (p) => p.replace("/Users/dev/", "~/"));
    expect(hot).toHaveLength(15);
    expect(hot[0]).toEqual({
      path: "~/repo/src/usage.ts",
      reads: 2,
      writes: 1,
      touches: 3,
      sessions: 2,
      tools: ["antigravity", "claude"],
      lastTs: expect.any(Number),
    });
    expect(hot.some((f) => f.path.includes(".claude") || f.path.includes(".gemini") || f.path.includes("/tmp/"))).toBe(false);
  });
});

describe("JSONL log parsing and CLI formatting for F-14 and F-15", () => {
  let root: string;
  const roots: string[] = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "inferencache-wm-"));
    roots.push(root);
    await mkdir(join(root, "claude", "projects", "-proj"), { recursive: true });
    await mkdir(join(root, "codex", "sessions"), { recursive: true });
    await mkdir(join(root, "antigravity", "brain", "conv-1", ".system_generated", "logs"), { recursive: true });
  });

  afterAll(async () => {
    for (const r of roots) await rm(r, { recursive: true, force: true });
  });

  const sources = (): LogSources => ({
    claude: [join(root, "claude", "projects")],
    codex: [join(root, "codex", "sessions")],
    antigravity: [join(root, "antigravity", "brain")],
    claudeConfig: [],
  });

  it("extracts Claude Code thinkingDurationMs, toolInputStreamMs, gitBranch, and Read/Edit/Write/MultiEdit touches without duplicate counting", async () => {
    const line1 = JSON.stringify({
      type: "assistant",
      timestamp: isoAt(30 * MIN),
      sessionId: "cc-1",
      cwd: "/Users/dev/app",
      gitBranch: "feature/pricing-and-brand-kits",
      thinkingDurationMs: 40 * MIN,
      requestId: "req_1",
      message: {
        id: "msg_1",
        model: "claude-opus-5-5",
        content: [{ type: "thinking", thinking: "..." }],
        usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 },
      },
    });
    // Same message.id + requestId: adds tool_use block & toolInputStreamMs, omits thinkingDurationMs (must preserve 40m!).
    const line2 = JSON.stringify({
      type: "assistant",
      timestamp: isoAt(30 * MIN),
      sessionId: "cc-1",
      cwd: "/Users/dev/app",
      gitBranch: "feature/pricing-and-brand-kits",
      toolInputStreamMs: 5 * MIN,
      requestId: "req_1",
      message: {
        id: "msg_1",
        model: "claude-opus-5-5",
        content: [
          { type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "/Users/dev/app/src/index.ts" } },
          { type: "tool_use", id: "toolu_2", name: "Edit", input: { file_path: "/Users/dev/app/src/index.ts" } },
          { type: "tool_use", id: "toolu_3", name: "Read", input: { file_path: "/Users/dev/.claude/settings.json" } },
        ],
        usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 },
      },
    });
    const line3 = JSON.stringify({
      type: "assistant",
      timestamp: isoAt(20 * MIN),
      sessionId: "cc-1",
      cwd: "/Users/dev/app",
      gitBranch: "main",
      thinkingDurationMs: 80 * MIN,
      requestId: "req_2",
      message: {
        id: "msg_2",
        model: "claude-sonnet-5-5",
        content: [
          { type: "tool_use", id: "toolu_4", name: "MultiEdit", input: { file_path: "/Users/dev/app/src/config.ts" } },
          { type: "tool_use", id: "toolu_5", name: "Write", input: { file_path: "/tmp/out.txt" } },
        ],
        usage: { input_tokens: 2000, output: 1000, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 0 },
      },
    });

    await writeFile(join(root, "claude", "projects", "-proj", "cc-1.jsonl"), `${[line1, line2, line2, line3].join("\n")}\n`);

    const log = await new UsageReader(sources()).read(NOW.getTime());
    expect(log.events).toHaveLength(2);
    expect(log.events[0]).toMatchObject({
      gitBranch: "feature/pricing-and-brand-kits",
      thinkingMs: 40 * MIN,
      toolStreamMs: 5 * MIN,
      fileTouches: [
        { path: "/Users/dev/app/src/index.ts", op: "read" },
        { path: "/Users/dev/app/src/index.ts", op: "write" },
      ],
    });
    expect(log.events[1]).toMatchObject({
      gitBranch: "main",
      thinkingMs: 80 * MIN,
      fileTouches: [{ path: "/Users/dev/app/src/config.ts", op: "write" }],
    });

    const data = summarizeUsage(log, { now: NOW, range: "24h", home: "/Users/dev" });
    expect(data.insights.waitTime.totalMs).toBe(125 * MIN);
    expect(data.insights.byBranch.map((b) => b.branch)).toEqual(["feature/pricing-and-brand-kits", "main"]);
    expect(data.insights.hotFiles).toEqual([
      {
        path: "~/app/src/index.ts",
        reads: 1,
        writes: 1,
        touches: 2,
        sessions: 1,
        tools: ["claude"],
        lastTs: expect.any(Number),
      },
      {
        path: "~/app/src/config.ts",
        reads: 0,
        writes: 1,
        touches: 1,
        sessions: 1,
        tools: ["claude"],
        lastTs: expect.any(Number),
      },
    ]);
    expect(data.insights.findings.find((f) => f.id === "claude-wait-time")).toMatchObject({ kind: "lever", figure: "2.1h" });

    const text = formatUsage(data);
    expect(text).toContain("Wait time      2h 5m");
    expect(text).toContain("Top git branches");
    expect(text).toContain("feature/pricing-and-brand-kits");
    expect(text).toContain("Hot workspace files");
    expect(text).toContain("~/app/src/index.ts");
  });

  it("parses Antigravity tool execution durations, bounded active turn latency, incremental tool completion, and file touches", async () => {
    const transcript = join(root, "antigravity", "brain", "conv-1", ".system_generated", "logs", "transcript.jsonl");
    const step1 = JSON.stringify({
      step_index: 1,
      type: "USER_INPUT",
      created_at: isoAt(40 * MIN),
      content: "Check status",
    });
    const step2 = JSON.stringify({
      step_index: 2,
      type: "PLANNER_RESPONSE",
      created_at: isoAt(39 * MIN + 50_000), // 10s after USER_INPUT
      model: "gemini-4-neon-high",
      input_tokens: 1000,
      cache_read_tokens: 0,
      output_tokens: 200,
      tool_calls: [
        { name: "read_file", args: { Path: '"/Users/dev/app/STATUS.md"' } },
        { name: "read_file", args: { Path: '"/Users/dev/.gemini/antigravity/brain/conv-1/notes.md"' } },
      ],
    });
    // Tool execution from 39m50s ago to 39m47s ago -> 3s toolExecMs.
    const step3 = JSON.stringify({
      step_index: 3,
      type: "GENERIC",
      created_at: isoAt(39 * MIN + 47_000),
      content: `Created At: ${isoAt(39 * MIN + 50_000)}\nCompleted At: ${isoAt(39 * MIN + 47_000)}\nFile content ok`,
    });
    const step4 = JSON.stringify({
      step_index: 4,
      type: "PLANNER_RESPONSE",
      created_at: isoAt(39 * MIN + 41_000), // 6s after step3 Completed At
      model: "gemini-4-neon-high",
      input_tokens: 500,
      cache_read_tokens: 1000,
      output_tokens: 300,
      tool_calls: [{ name: "edit_file", args: { Path: '"/Users/dev/app/STATUS.md"' } }],
    });
    // 25 minute user idle gap (no USER_INPUT) -> MUST be excluded (> 5 min)!
    const step5 = JSON.stringify({
      step_index: 5,
      type: "PLANNER_RESPONSE",
      created_at: isoAt(14 * MIN),
      model: "gemini-4-neon-high",
      input_tokens: 500,
      cache_read_tokens: 0,
      output_tokens: 100,
    });

    await writeFile(transcript, `${[step1, step2, step3, step4, step5].join("\n")}\n`);
    const reader = new UsageReader(sources());
    const log1 = await reader.read(NOW.getTime());
    expect(log1.events).toHaveLength(3);
    expect(log1.events[0]).toMatchObject({
      thinkingMs: 10_000,
      toolExecMs: 3_000,
      fileTouches: [{ path: "/Users/dev/app/STATUS.md", op: "read" }],
    });
    expect(log1.events[1]).toMatchObject({
      thinkingMs: 6_000,
      fileTouches: [{ path: "/Users/dev/app/STATUS.md", op: "write" }],
    });
    expect(log1.events[2]!.thinkingMs).toBeUndefined();

    // Incremental append: tool execution result for step 5 arrives on the next poll.
    const step6 = JSON.stringify({
      step_index: 6,
      type: "GENERIC",
      created_at: isoAt(13 * MIN + 55_000),
      content: `Created At: ${isoAt(14 * MIN)}\nCompleted At: ${isoAt(13 * MIN + 55_000)}\nDone`,
    });
    await appendFile(transcript, `${step6}\n`);
    const log2 = await reader.read(NOW.getTime() + 5_000);
    expect(log2.events[2]!.toolExecMs).toBe(5_000);

    const data = summarizeUsage(log2, { now: new Date(NOW.getTime() + 5_000), range: "24h", home: "/Users/dev" });
    expect(data.insights.waitTime.thinkingMs).toBe(16_000);
    expect(data.insights.waitTime.toolExecMs).toBe(8_000);
    expect(data.insights.waitTime.totalMs).toBe(24_000);
    expect(data.insights.hotFiles[0]).toMatchObject({ path: "~/app/STATUS.md", reads: 1, writes: 1, touches: 2 });
  });

  it("does not double-count Claude Code wait times or touches across resumed session copies", async () => {
    const replyLine = JSON.stringify({
      type: "assistant",
      timestamp: isoAt(20 * MIN),
      sessionId: "cc-orig",
      cwd: "/Users/dev/app",
      gitBranch: "feat/resumed",
      thinkingDurationMs: 12_000,
      toolInputStreamMs: 3_000,
      requestId: "req_r1",
      message: {
        id: "msg_r1",
        model: "claude-opus-5-5",
        content: [{ type: "tool_use", id: "toolu_r1", name: "Read", input: { file_path: "/Users/dev/app/README.md" } }],
        usage: { input_tokens: 500, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    });
    await writeFile(join(root, "claude", "projects", "-proj", "cc-orig.jsonl"), `${replyLine}\n`);
    await writeFile(join(root, "claude", "projects", "-proj", "cc-resumed.jsonl"), `${replyLine}\n`);

    const log = await new UsageReader(sources()).read(NOW.getTime());
    expect(log.events).toHaveLength(1);
    expect(log.events[0]).toMatchObject({
      gitBranch: "feat/resumed",
      thinkingMs: 12_000,
      toolStreamMs: 3_000,
      fileTouches: [{ path: "/Users/dev/app/README.md", op: "read" }],
    });
  });
});

describe("summarizeUsage integration", () => {
  it("keeps empty workflow metrics valid when no wait times, branches, or file touches exist", () => {
    const data = summarizeUsage(logOf([makeEvent()]), { now: NOW, range: "24h" });
    expect(data.insights.waitTime).toEqual({
      totalMs: 0,
      thinkingMs: 0,
      toolStreamMs: 0,
      toolExecMs: 0,
      byTool: [],
      byModel: [],
      topSessions: [],
    });
    expect(data.insights.byBranch).toEqual([]);
    expect(data.insights.hotFiles).toEqual([]);
  });
});

describe("cross-platform path handling (macOS, Linux, Windows)", () => {
  it("normalizes Windows drive-letter paths and resolves relative paths against Windows cwd", () => {
    expect(normalizeFilePath("C:\\Users\\alice\\repo\\src\\index.ts")).toBe("C:/Users/alice/repo/src/index.ts");
    expect(normalizeFilePath("src\\app.ts", "C:\\Users\\alice\\repo")).toBe("C:/Users/alice/repo/src/app.ts");
    expect(normalizeFilePath("..\\shared\\util.ts", "C:\\Users\\alice\\repo\\app")).toBe("C:/Users/alice/repo/shared/util.ts");
  });

  it("excludes Windows temp and sensitive credential paths", () => {
    expect(isExcludedFilePath("C:\\Users\\alice\\AppData\\Local\\Temp\\scratch.txt")).toBe(true);
    expect(isExcludedFilePath("C:\\Users\\alice\\.ssh\\id_ed25519")).toBe(true);
    expect(isExcludedFilePath("C:\\Users\\alice\\repo\\.env.local")).toBe(true);
    expect(isExcludedFilePath("C:\\Users\\alice\\repo\\.env.example")).toBe(false);
  });

  it("shortens Windows and mixed-separator home paths cleanly", () => {
    expect(shortPath("C:/Users/alice/repo/app.ts", "C:\\Users\\alice")).toBe("~/repo/app.ts");
    expect(shortPath("c:\\users\\alice\\repo", "C:\\Users\\alice")).toBe("~/repo");
    expect(shortPath("/home/alice/repo", "/home/alice")).toBe("~/repo");
  });
});

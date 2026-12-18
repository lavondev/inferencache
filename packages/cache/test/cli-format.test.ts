import { execFile, type spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import {
  computeWorkSplit,
  filterUsageByAgent,
  formatUsageCompact,
  openBrowserUrl,
  parseAgentFlag,
  wrapWords,
} from "../src/cli-format.ts";
import { createFileParseHealth, summarizeParseHealth } from "../src/diagnostics/parse-health.ts";
import { formatUsage, summarizeUsage, type LogSources, type Tool, type UsageData, type UsageEvent, type UsageLog } from "../src/usage.ts";

const execFileAsync = promisify(execFile);
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const CLI_PATH = join(THIS_DIR, "..", "src", "cli.ts");

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = new Date("2026-12-15T12:00:00.000Z");
const NOW_MS = NOW.getTime();

const HOME = "/Users/dev";
const DEFAULT_SOURCES: LogSources = {
  claude: [`${HOME}/.config/claude/projects`, `${HOME}/.claude/projects`],
  codex: [`${HOME}/.codex/sessions`, `${HOME}/.codex/archived_sessions`],
  antigravity: [`${HOME}/.gemini/antigravity/brain`],
  claudeConfig: [`${HOME}/.claude.json`],
};

function makeMultiAgentFixture(): UsageData {
  const baseTs = NOW_MS - 6 * HOUR;
  const events: UsageEvent[] = [];

  // Claude Code: warm context followed by idle cache break + shape-change break + recurring Bash errors + thinking wait
  for (let i = 0; i < 6; i++) {
    const isIdleBreak = i === 2;
    const isShapeBreak = i === 4;
    const ts =
      i === 0
        ? baseTs
        : isIdleBreak
          ? baseTs + 20 * MIN
          : isShapeBreak
            ? baseTs + 22 * MIN
            : baseTs + i * MIN;
    events.push({
      tool: "claude",
      ts,
      model: "claude-opus-5-5",
      usage: {
        input: isIdleBreak || isShapeBreak ? 80_000 : 2_500,
        output: 1_200,
        cacheRead: isIdleBreak || isShapeBreak ? 5_000 : 90_000,
        cacheWrite5m: isIdleBreak || isShapeBreak ? 15_000 : 3_000,
        cacheWrite1h: 0,
      },
      valueUsd: isIdleBreak || isShapeBreak ? 2.4 : 0.85,
      session: "cc-sess-1",
      project: `${HOME}/repo-alpha`,
      tools: ["Bash", "Read"],
      shapeHash: i >= 4 ? "shape-b" : "shape-a",
      turnKey: `cc-turn-${i}`,
      gitBranch: "feat/diagnostics",
      thinkingMs: 45_000,
      toolStreamMs: 5_000,
      fileTouches: [
        { path: `${HOME}/repo-alpha/src/shared.ts`, op: "read" },
        { path: `${HOME}/repo-alpha/src/claude-only.ts`, op: "write" },
      ],
      ...(i >= 1 && i <= 5
        ? { errorTools: [{ name: "Bash", category: "exit_nonzero" as const }] }
        : {}),
    });
  }

  // Claude Code subagent session
  events.push({
    tool: "claude",
    ts: baseTs + 30 * MIN,
    model: "claude-opus-5-5",
    usage: { input: 4_000, output: 1_000, cacheRead: 40_000, cacheWrite5m: 2_000, cacheWrite1h: 0 },
    valueUsd: 0.65,
    session: "cc-sess-1:sub-1",
    parentSession: "cc-sess-1",
    isSubagent: true,
    project: `${HOME}/repo-alpha`,
    gitBranch: "feat/diagnostics",
    thinkingMs: 12_000,
  });

  // Codex: 3 clean turns
  for (let i = 0; i < 3; i++) {
    events.push({
      tool: "codex",
      ts: baseTs + (40 + i) * MIN,
      model: "gpt-5",
      usage: { input: 5_000, output: 1_500, cacheRead: 35_000, cacheWrite5m: 0, cacheWrite1h: 0 },
      valueUsd: 0.35,
      session: "cx-sess-1",
      project: `${HOME}/repo-beta`,
      tools: ["shell"],
    });
  }

  // Antigravity: warm context + active miss break + subagent launches (inherit) + recurring run_command errors + wait
  for (let i = 0; i < 6; i++) {
    const isActiveBreak = i === 3;
    events.push({
      tool: "antigravity",
      ts: baseTs + (60 + i) * MIN,
      model: "gemini-4-neon-high",
      usage: {
        input: isActiveBreak ? 70_000 : 3_000,
        output: 1_100,
        cacheRead: isActiveBreak ? 4_000 : 65_000,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
      },
      valueUsd: isActiveBreak ? 1.5 : 0.45,
      session: "ag-sess-1",
      project: `${HOME}/repo-alpha`,
      tools: ["run_command", "read_file", "invoke_subagent"],
      turnKey: `ag-turn-${i}`,
      thinkingMs: 25_000,
      toolExecMs: 10_000,
      fileTouches: [
        { path: `${HOME}/repo-alpha/src/shared.ts`, op: "write" },
        { path: `${HOME}/repo-alpha/src/ag-only.ts`, op: "read" },
      ],
      subagentLaunches: [{ model: i === 0 ? "flash" : "inherit", typeName: "research" }],
      ...(i >= 1 && i <= 5
        ? { errorTools: [{ name: "run_command", category: "permission_denied" as const }] }
        : {}),
    });
  }

  const declaredTools: Record<string, number> = {
    Bash: 1200,
    Read: 900,
    mcp__jira__search_issues: 3200,
    mcp__jira__create_issue: 3600,
    mcp__jira__update_issue: 3400,
    mcp__slack__post_message: 2800,
  };

  const log: UsageLog = {
    events,
    codexLimits: null,
    found: { claude: true, codex: true, antigravity: true },
    dirs: {
      claude: [`${HOME}/.claude/projects`],
      codex: [`${HOME}/.codex/sessions`],
      antigravity: [`${HOME}/.gemini/antigravity/brain`],
    },
    files: { claude: 8, codex: 3, antigravity: 5 },
    sources: DEFAULT_SOURCES,
    payloads: {
      outputs: [
        {
          tool: "claude",
          session: "cc-sess-1",
          project: `${HOME}/repo-alpha`,
          ts: baseTs + MIN,
          turnKey: "cc-turn-1",
          toolName: "Bash",
          bytes: 48_000,
        },
        {
          tool: "claude",
          session: "cc-sess-1",
          project: `${HOME}/repo-alpha`,
          ts: baseTs + 2 * MIN,
          turnKey: "cc-turn-2",
          toolName: "Read",
          bytes: 24_000,
          filePath: `${HOME}/repo-alpha/src/claude-only.ts`,
        },
        {
          tool: "antigravity",
          session: "ag-sess-1",
          project: `${HOME}/repo-alpha`,
          ts: baseTs + 61 * MIN,
          turnKey: "ag-turn-1",
          toolName: "run_command",
          bytes: 36_000,
        },
      ],
      fileAccesses: [
        {
          tool: "claude",
          session: "cc-sess-1",
          project: `${HOME}/repo-alpha`,
          ts: baseTs + MIN,
          kind: "read",
          toolName: "Read",
          path: `${HOME}/repo-alpha/src/claude-only.ts`,
          rangeKey: "whole",
          isWholeFile: true,
          isMedia: false,
          bytes: 24_000,
        },
        {
          tool: "claude",
          session: "cc-sess-1",
          project: `${HOME}/repo-alpha`,
          ts: baseTs + 2 * MIN,
          kind: "read",
          toolName: "Read",
          path: `${HOME}/repo-alpha/src/claude-only.ts`,
          rangeKey: "whole",
          isWholeFile: true,
          isMedia: false,
          bytes: 24_000,
        },
        {
          tool: "antigravity",
          session: "ag-sess-1",
          project: `${HOME}/repo-alpha`,
          ts: baseTs + 61 * MIN,
          kind: "read",
          toolName: "read_file",
          path: `${HOME}/repo-alpha/src/ag-only.ts`,
          rangeKey: "1:100",
          isWholeFile: false,
          isMedia: false,
          bytes: 4_000,
        },
        {
          tool: "antigravity",
          session: "ag-sess-1",
          project: `${HOME}/repo-alpha`,
          ts: baseTs + 62 * MIN,
          kind: "read",
          toolName: "read_file",
          path: `${HOME}/repo-alpha/src/ag-only.ts`,
          rangeKey: "1:100",
          isWholeFile: false,
          isMedia: false,
          bytes: 4_000,
        },
      ],
    },
    claudeSchemas: ["cc-sess-1", "cc-sess-2", "cc-sess-3"].map((session) => ({
      session,
      hasShape: true,
      firstTs: baseTs,
      lastTs: baseTs + 25 * MIN,
      declaredTools,
      systemBytes: 12_000,
      toolsUsed: { Bash: 4, Read: 3 },
      attachments: [],
    })),
  };

  return summarizeUsage(log, { now: NOW, range: "7d", home: HOME });
}

function makeEmptyFixture(): UsageData {
  const log: UsageLog = {
    events: [],
    codexLimits: null,
    found: { claude: false, codex: false, antigravity: false },
    dirs: { claude: [], codex: [], antigravity: [] },
    files: { claude: 0, codex: 0, antigravity: 0 },
    sources: DEFAULT_SOURCES,
  };
  return summarizeUsage(log, { now: NOW, range: "7d", home: HOME });
}

describe("parseAgentFlag", () => {
  it("returns null when omitted and parses valid agents and aliases case-insensitively", () => {
    expect(parseAgentFlag(undefined)).toBeNull();
    expect(parseAgentFlag("claude")).toBe("claude");
    expect(parseAgentFlag("  CLAUDE  ")).toBe("claude");
    expect(parseAgentFlag("claude-code")).toBe("claude");
    expect(parseAgentFlag(" Claude-Code ")).toBe("claude");
    expect(parseAgentFlag("codex")).toBe("codex");
    expect(parseAgentFlag("CODEX")).toBe("codex");
    expect(parseAgentFlag("antigravity")).toBe("antigravity");
    expect(parseAgentFlag(" AntiGravity ")).toBe("antigravity");
  });

  it("returns 'invalid' for unknown or empty values", () => {
    expect(parseAgentFlag("")).toBe("invalid");
    expect(parseAgentFlag("   ")).toBe("invalid");
    expect(parseAgentFlag("cursor")).toBe("invalid");
    expect(parseAgentFlag("all")).toBe("invalid");
    expect(parseAgentFlag("claude_code")).toBe("invalid");
  });
});

describe("computeWorkSplit", () => {
  it("computes fresh work (input + output + cacheWrite) vs cacheRead and prompt cache hit rate", () => {
    const split = computeWorkSplit({
      input: 30_000,
      output: 20_000,
      cacheRead: 900_000,
      cacheWrite: 70_000,
    });
    expect(split.freshTokens).toBe(120_000);
    expect(split.cachedTokens).toBe(900_000);
    expect(split.totalTokens).toBe(1_020_000);
    expect(split.freshShare).toBeCloseTo(120_000 / 1_020_000, 6);
    expect(split.promptTokens).toBe(1_000_000);
    expect(split.cacheHitRate).toBeCloseTo(0.9, 6);
  });

  it("handles zero tokens safely without NaN", () => {
    const split = computeWorkSplit({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    expect(split).toEqual({
      freshTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      freshShare: 0,
      promptTokens: 0,
      cacheHitRate: 0,
    });
  });
});

describe("filterUsageByAgent", () => {
  it("scopes tools, timeline, projects, models, and all insight sub-reports purely to the chosen agent", () => {
    const full = makeMultiAgentFixture();
    const snapshotBefore = JSON.stringify(full);

    for (const agent of ["claude", "codex", "antigravity"] as readonly Tool[]) {
      const scoped = filterUsageByAgent(full, agent);

      expect(scoped.tools.map((t) => t.tool)).toEqual([agent]);
      expect(scoped.byProject.every((p) => p.tool === agent)).toBe(true);
      expect(scoped.byModel.every((m) => m.tool === agent)).toBe(true);

      for (const bucket of scoped.timeline.buckets) {
        if (agent !== "claude") {
          expect(bucket.claudeUsd).toBe(0);
          expect(bucket.claudeTokens).toBe(0);
        }
        if (agent !== "codex") {
          expect(bucket.codexUsd).toBe(0);
          expect(bucket.codexTokens).toBe(0);
        }
        if (agent !== "antigravity") {
          expect(bucket.antigravityUsd).toBe(0);
          expect(bucket.antigravityTokens).toBe(0);
        }
      }

      const ins = scoped.insights;
      expect(ins.findings.every((f) => f.tool === agent)).toBe(true);
      expect(ins.sessions.every((s) => s.tool === agent)).toBe(true);
      expect(ins.cacheHealth.every((c) => c.tool === agent)).toBe(true);
      expect(ins.cacheForensics.every((c) => c.tool === agent)).toBe(true);
      expect(ins.toolBloat.every((b) => b.tool === agent)).toBe(true);
      expect(ins.subagents.every((s) => s.tool === agent)).toBe(true);
      expect(ins.hotFiles.every((f) => f.tools.includes(agent))).toBe(true);

      // Shared file touched by both Claude and Antigravity is kept for both, excluded for Codex
      const hasShared = ins.hotFiles.some((f) => f.path.endsWith("src/shared.ts"));
      expect(hasShared).toBe(agent === "claude" || agent === "antigravity");

      // Error clusters recomputed strictly from matching agent
      expect(ins.errorClusters.byTool.every((e) => e.tool === agent)).toBe(true);
      expect(ins.errorClusters.clusters.every((c) => c.tool === agent)).toBe(true);
      expect(ins.errorClusters.retryStreaks.every((r) => r.tool === agent)).toBe(true);
      if (agent === "codex") {
        expect(ins.errorClusters.totalErrors).toBe(0);
        expect(ins.errorClusters.totalRecoveryUsd).toBe(0);
      } else {
        expect(ins.errorClusters.totalErrors).toBe(5);
        expect(ins.errorClusters.totalErrors).toBeLessThan(full.insights.errorClusters.totalErrors);
      }

      // Wait time recomputed strictly from matching agent
      expect(ins.waitTime.byTool.every((w) => w.tool === agent)).toBe(true);
      expect(ins.waitTime.byModel.every((m) => m.tool === agent)).toBe(true);
      expect(ins.waitTime.topSessions.every((s) => s.tool === agent)).toBe(true);
      expect(ins.waitTime.totalMs).toBe(ins.waitTime.byTool.reduce((s, w) => s + w.totalMs, 0));

      // Payload bloat scoped
      expect(ins.payloadBloat.byAgent.every((a) => a.tool === agent)).toBe(true);
      expect(ins.payloadBloat.byTool.every((t) => t.tool === agent)).toBe(true);
      expect(ins.payloadBloat.topPayloads.every((p) => p.tool === agent)).toBe(true);
      expect(ins.payloadBloat.fileReads.topRepeated.every((r) => r.tool === agent)).toBe(true);

      // Schema tax scoped
      if (agent === "claude") {
        expect(ins.schemaTax.claude).not.toBeNull();
        expect(ins.schemaTax.antigravity).toBeNull();
      } else if (agent === "antigravity") {
        expect(ins.schemaTax.claude).toBeNull();
        expect(ins.schemaTax.antigravity).not.toBeNull();
      } else {
        expect(ins.schemaTax.claude).toBeNull();
        expect(ins.schemaTax.antigravity).toBeNull();
      }

      // Full formatUsage also works cleanly on filtered data without leaking other tools
      const formattedFull = formatUsage(scoped);
      if (agent === "codex") {
        expect(formattedFull).toContain("Codex");
        expect(formattedFull).not.toContain("Antigravity launches");
        expect(formattedFull).not.toContain("Low-use MCP servers");
      }
    }

    // Pure function check: original UsageData untouched
    expect(JSON.stringify(full)).toBe(snapshotBefore);
  });

  it("preserves and scopes optional parseHealth metadata when present", () => {
    const withByTool = makeMultiAgentFixture();
    withByTool.parseHealth = {
      status: "warn",
      filesScanned: 16,
      unreadableFiles: 1,
      malformedLines: 3,
      oversizedLines: 0,
      droppedUsageLines: 0,
      unpricedModels: ["codex-experimental"],
      warnings: ["Codex: 3 malformed JSON lines skipped"],
      byTool: {
        claude: {
          tool: "claude",
          filesScanned: 8,
          unreadableFiles: 0,
          totalLines: 120,
          matchedLines: 80,
          malformedLines: 0,
          oversizedLines: 0,
          droppedUsageLines: 0,
          unknownTypes: [],
          unpricedModels: [],
          unpricedEvents: 0,
          status: "ok",
        },
        codex: {
          tool: "codex",
          filesScanned: 3,
          unreadableFiles: 1,
          totalLines: 40,
          matchedLines: 20,
          malformedLines: 3,
          oversizedLines: 0,
          droppedUsageLines: 0,
          unknownTypes: [],
          unpricedModels: ["codex-experimental"],
          unpricedEvents: 2,
          status: "warn",
        },
        antigravity: {
          tool: "antigravity",
          filesScanned: 5,
          unreadableFiles: 0,
          totalLines: 60,
          matchedLines: 45,
          malformedLines: 0,
          oversizedLines: 0,
          droppedUsageLines: 0,
          unknownTypes: [],
          unpricedModels: [],
          unpricedEvents: 0,
          status: "ok",
        },
      },
    };
    const claudeScoped = filterUsageByAgent(withByTool, "claude");
    expect(claudeScoped.parseHealth?.status).toBe("ok");
    expect(claudeScoped.parseHealth?.filesScanned).toBe(8);
    expect(claudeScoped.parseHealth?.malformedLines).toBe(0);
    expect(claudeScoped.parseHealth?.unpricedModels).toEqual([]);
    expect(claudeScoped.parseHealth?.warnings).toEqual([]);
    const codexScoped = filterUsageByAgent(withByTool, "codex");
    expect(codexScoped.parseHealth).toMatchObject({ status: "warn", filesScanned: 3, malformedLines: 3 });
    expect(codexScoped.parseHealth?.warnings).toEqual(["Codex: 3 malformed JSON lines skipped"]);
  });
});

describe("formatUsageCompact", () => {
  const ANSI_ESCAPE_RE = /\x1b\[/;

  it("renders an aligned ~78-col monochrome box with multi-agent totals, strips, fixes, and zero ANSI escapes", () => {
    const data = makeMultiAgentFixture();
    const card = formatUsageCompact(data);
    const lines = card.split("\n");

    expect(card).not.toMatch(ANSI_ESCAPE_RE);
    expect(lines[0]?.startsWith("╭─")).toBe(true);
    expect(lines[0]?.endsWith("─╮")).toBe(true);
    expect(lines[lines.length - 1]?.startsWith("╰─")).toBe(true);
    expect(lines[lines.length - 1]?.endsWith("─╯")).toBe(true);

    // Every single line must share identical width and sit at ~78 columns (<= 80)
    const width = lines[0]!.length;
    expect(width).toBe(78);
    for (const line of lines) {
      expect(line.length).toBe(width);
      expect(line.length).toBeLessThanOrEqual(80);
    }

    // Header, active agents, and Total row
    expect(card).toContain("Inferencache · Local Agent Diagnostics (Last 7 days)");
    expect(card).toContain("100% local · zero proxy · API-equiv waste & cache audit");
    expect(card).toContain("Claude Code");
    expect(card).toContain("Codex");
    expect(card).toContain("Antigravity");
    expect(card).toContain("Total");
    expect(card).toContain("Fresh work:");

    // Key diagnostic strips
    expect(card).toContain("Cache breaks");
    expect(card).toContain("Context bloat");
    expect(card).toContain("Friction");

    // Top Fixes + Footer command
    expect(card).toContain("Top Fixes");
    expect(card).toMatch(/\[(waste|lever)\]/);
    expect(card).toContain("Run: npx @inferencache/cache dashboard --open");
  });

  it("omits Total row when filtered to a single active agent", () => {
    const single = filterUsageByAgent(makeMultiAgentFixture(), "claude");
    const card = formatUsageCompact(single);
    expect(card).toContain("Claude Code");
    expect(card).not.toContain("Antigravity");
    expect(card).not.toMatch(/│ Total\s+/);
  });

  it("shows a clean 1-line empty state naming checked folders when no events exist in range", () => {
    const empty = makeEmptyFixture();
    const card = formatUsageCompact(empty);
    const lines = card.split("\n");

    expect(card).not.toMatch(ANSI_ESCAPE_RE);
    for (const line of lines) {
      expect(line.length).toBe(78);
    }
    expect(card).toContain("~/.claude/projects");
    expect(card).toContain("~/.codex/sessions");
    expect(card).toContain("~/.gemini/antigravity/brain");
    expect(card).not.toContain("Fresh / Cached");
    expect(card).not.toContain("Top Fixes");
  });

  it("shows parse warnings, 1h idle breaks, and unpriced work", () => {
    const data = makeMultiAgentFixture();
    data.parseHealth = summarizeParseHealth({
      filesScanned: { claude: 8, codex: 3, antigravity: 8 },
      fileStates: [{ tool: "claude", health: { ...createFileParseHealth(), malformedLines: 3 } }],
    });
    data.insights.cacheForensics.find((f) => f.tool === "claude")!.idleTtl1h = { count: 1, costUsd: 0.9, tokens: 90_000 };
    const codex = data.tools.find((t) => t.tool === "codex")!;
    codex.totals = { ...codex.totals, valueUsd: 0, unpricedEvents: codex.totals.events };

    const card = formatUsageCompact(data);
    expect(card).toContain("Parse health: warn · 19 files scanned · 1 warning");
    expect(card).toContain("! Claude Code: 3 malformed JSON lines skipped");
    expect(card).toContain("(1 1h)");
    expect(card).toMatch(/│ Codex .* unpriced │/);
    expect(card).toMatch(/│ Total .*\$[\d.]+\+ │/);
    for (const line of card.split("\n")) expect(line.length).toBe(78);
  });

  it("never claims logs are healthy when they weren't checked", () => {
    const data = makeMultiAgentFixture();
    delete data.parseHealth;
    const card = formatUsageCompact(data);
    expect(card).toContain("Parse health: not checked");
    expect(card).not.toContain("Parse health: ok");
  });
});

describe("openBrowserUrl", () => {
  interface SpawnCall {
    command: string;
    args: readonly string[];
    options: Record<string, unknown>;
    unreffed: boolean;
    emitError: (err: Error) => void;
  }

  function createMockSpawner(): { calls: SpawnCall[]; spawnFn: typeof spawn } {
    const calls: SpawnCall[] = [];
    const spawnFn = ((command: string, args: readonly string[], options: Record<string, unknown>) => {
      const emitter = new EventEmitter();
      const record: SpawnCall = {
        command,
        args,
        options,
        unreffed: false,
        emitError: (err: Error) => {
          emitter.emit("error", err);
        },
      };
      calls.push(record);
      return Object.assign(emitter, {
        unref() {
          record.unreffed = true;
        },
      });
    }) as unknown as typeof spawn;
    return { calls, spawnFn };
  }

  it("spawns platform-appropriate browser opener on darwin, win32, and linux", () => {
    const url = "http://localhost:8788/dashboard";

    const mac = createMockSpawner();
    expect(openBrowserUrl(url, { platform: "darwin", spawnFn: mac.spawnFn })).toBe(true);
    expect(mac.calls).toHaveLength(1);
    expect(mac.calls[0]?.command).toBe("open");
    expect(mac.calls[0]?.args).toEqual([url]);
    expect(mac.calls[0]?.options).toEqual({ detached: true, stdio: "ignore" });
    expect(mac.calls[0]?.unreffed).toBe(true);

    const win = createMockSpawner();
    expect(openBrowserUrl("http://127.0.0.1:8788/dashboard", { platform: "win32", spawnFn: win.spawnFn })).toBe(true);
    expect(win.calls).toHaveLength(1);
    expect(win.calls[0]?.command).toBe("cmd");
    expect(win.calls[0]?.args).toEqual(["/c", "start", "", "http://127.0.0.1:8788/dashboard"]);
    expect(win.calls[0]?.unreffed).toBe(true);

    const lin = createMockSpawner();
    expect(openBrowserUrl(url, { platform: "linux", spawnFn: lin.spawnFn })).toBe(true);
    expect(lin.calls).toHaveLength(1);
    expect(lin.calls[0]?.command).toBe("xdg-open");
    expect(lin.calls[0]?.args).toEqual([url]);
    expect(lin.calls[0]?.unreffed).toBe(true);
  });

  it("rejects non-localhost, credentialed, or shell-injection URLs without spawning", () => {
    const mock = createMockSpawner();
    const rejected = [
      "",
      "https://evil.example.com/dashboard",
      "http://evil.com:8788/dashboard",
      "http://localhost:@evil.com:8788/dashboard",
      "http://localhost/dashboard",
      "http://0.0.0.0:8788/dashboard",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "http://localhost:8788/dashboard&calc.exe",
      "http://localhost:8788/dashboard\" && whoami",
      "http://localhost:99999/dashboard",
    ];
    for (const bad of rejected) {
      expect(openBrowserUrl(bad, { platform: "darwin", spawnFn: mock.spawnFn })).toBe(false);
    }
    expect(mock.calls).toHaveLength(0);
  });

  it("swallows async ENOENT errors and synchronous spawn throws without crashing", () => {
    const mock = createMockSpawner();
    expect(openBrowserUrl("http://localhost:8788/dashboard", { platform: "linux", spawnFn: mock.spawnFn })).toBe(true);
    expect(() => {
      const enoent = Object.assign(new Error("spawn xdg-open ENOENT"), { code: "ENOENT" });
      mock.calls[0]!.emitError(enoent);
    }).not.toThrow();

    const throwingSpawn = (() => {
      throw new Error("spawn EACCES");
    }) as unknown as typeof spawn;
    expect(openBrowserUrl("http://localhost:8788/dashboard", { platform: "linux", spawnFn: throwingSpawn })).toBe(
      false,
    );
  });
});

describe("CLI integration (usage --compact, --agent, --json, --help)", () => {
  const tempRoots: string[] = [];

  afterAll(async () => {
    for (const dir of tempRoots) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function makeTempEnv(): Promise<NodeJS.ProcessEnv> {
    const root = await mkdtemp(join(tmpdir(), "inferencache-cli-fmt-"));
    tempRoots.push(root);
    const claudeBase = join(root, "claude");
    const codexBase = join(root, "codex");
    const agBase = join(root, "ag");
    await mkdir(join(claudeBase, "projects", "-demo"), { recursive: true });
    await mkdir(join(codexBase, "sessions", "2026", "12", "15"), { recursive: true });
    await mkdir(join(agBase, "brain"), { recursive: true });

    const ts = new Date(Date.now() - 10 * MIN).toISOString();
    await writeFile(
      join(claudeBase, "projects", "-demo", "sess-1.jsonl"),
      `${JSON.stringify({
        type: "assistant",
        timestamp: ts,
        sessionId: "sess-1",
        cwd: "/tmp/demo",
        requestId: "req_1",
        message: {
          id: "msg_1",
          model: "claude-sonnet-5-5",
          role: "assistant",
          content: [{ type: "text", text: "done" }],
          usage: {
            input_tokens: 1500,
            output_tokens: 500,
            cache_read_input_tokens: 18000,
            cache_creation_input_tokens: 2000,
          },
        },
      })}\n`,
      "utf8",
    );

    return {
      ...process.env,
      CLAUDE_CONFIG_DIR: claudeBase,
      CODEX_HOME: codexBase,
      ANTIGRAVITY_HOME: agBase,
    };
  }

  it("highlights --compact, --agent, and --open in --help", async () => {
    const { stdout } = await execFileAsync(process.execPath, ["--disable-warning=ExperimentalWarning", CLI_PATH, "--help"]);
    expect(stdout).toContain("--compact");
    expect(stdout).toContain("--agent");
    expect(stdout).toContain("--open");
    expect(stdout).toContain("No proxy");
    // Unreleased commands stay out of the help.
    expect(stdout).not.toMatch(/\bstart\b|\breport\b|--db|--hashes-only/);
  });

  it("renders compact card with --compact, pure JSON with --compact --json, and exits 1 on invalid --agent", async () => {
    const env = await makeTempEnv();

    const compactRes = await execFileAsync(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", CLI_PATH, "usage", "--compact", "--agent", "claude-code"],
      { env },
    );
    expect(compactRes.stdout).toContain("╭─");
    expect(compactRes.stdout).toContain("Claude Code");
    expect(compactRes.stdout).not.toContain("Codex");

    const jsonRes = await execFileAsync(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", CLI_PATH, "usage", "--compact", "--json", "--agent", "claude"],
      { env },
    );
    const parsed = JSON.parse(jsonRes.stdout) as UsageData;
    expect(parsed.mode).toBe("subscriptions");
    expect(parsed.tools.map((t) => t.tool)).toEqual(["claude"]);

    await expect(
      execFileAsync(
        process.execPath,
        ["--disable-warning=ExperimentalWarning", CLI_PATH, "usage", "--agent", "not-an-agent"],
        { env },
      ),
    ).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("--agent takes claude, codex, or antigravity"),
    });
  });
});

describe("wrapWords", () => {
  it("breaks at spaces and never cuts a word", () => {
    const lines = wrapWords("Prompt cache broke 85 times in Antigravity, adding $48.70 of fresh work", 30, 3);
    expect(lines.every((l) => l.length <= 30)).toBe(true);
    expect(lines.join(" ")).toBe("Prompt cache broke 85 times in Antigravity, adding $48.70 of fresh work");
  });

  it("keeps room on the last line for what follows it", () => {
    const lines = wrapWords("one two three four five six", 12, 2, 5);
    expect(lines.at(-1)!.length).toBeLessThanOrEqual(7);
    // One line that fits the width but not the reserve moves its last word down.
    expect(wrapWords("a fairly long fix title here", 28, 2, 8)).toEqual(["a fairly long fix title", "here"]);
  });

  it("ends text that still does not fit at a whole word", () => {
    const lines = wrapWords("alpha beta gamma delta epsilon zeta eta theta", 12, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^[a-z ]+\.\.\.$/);
    expect(lines[1]!.length).toBeLessThanOrEqual(12);
    for (const word of lines[1]!.replace("...", "").split(" ")) expect("alpha beta gamma delta epsilon zeta eta theta".split(" ")).toContain(word);
  });

  it("lays fix titles out on whole words, with a hanging indent, inside the box", () => {
    const rows = formatUsageCompact(makeMultiAgentFixture()).split("\n");
    const start = rows.findIndex((r) => r.includes("Top Fixes"));
    const fixRows = rows.slice(start + 1, rows.findIndex((r, i) => i > start && r.startsWith("├")));
    expect(fixRows.length).toBeGreaterThan(0);
    for (const row of fixRows) {
      expect(row).toMatch(/^│ (\d\. \[\w+\] | {11})\S/);
      expect(row).not.toMatch(/\w\.\.\.\s*->|->\.\.\./);
    }
    expect(rows.every((r) => [...r].length === [...rows[0]!].length)).toBe(true);
  });

  it("returns one line when the text fits", () => {
    expect(wrapWords("short title", 40, 2)).toEqual(["short title"]);
  });
});

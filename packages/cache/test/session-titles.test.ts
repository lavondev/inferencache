import { afterEach, describe, expect, it } from "vitest";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { handleInternal } from "../src/dashboard.ts";
import { cleanTitle, MAX_TITLE_CHARS, parseAnnotationTitle, parseCodexIndex, promptTitle } from "../src/session-titles.ts";
import { formatUsageCompact } from "../src/cli-format.ts";
import { formatUsage, loadUsage, UsageReader, type LogSources, type Tool } from "../src/usage.ts";

// Fixture logs shaped like the lines each agent writes, with made-up text.

const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await rm(r, { recursive: true, force: true });
});

async function home(files: Record<string, readonly unknown[] | string>): Promise<{ root: string; sources: LogSources }> {
  const root = await mkdtemp(join(tmpdir(), "inferencache-titles-"));
  roots.push(root);
  for (const [path, rows] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), typeof rows === "string" ? rows : rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  }
  return {
    root,
    sources: { claude: [join(root, "claude/projects")], codex: [join(root, "codex/sessions")], antigravity: [join(root, "ag/brain")], claudeConfig: [] },
  };
}

const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
let n = 0;
const reply = (sessionId: string, extra: object = {}) => ({
  type: "assistant",
  timestamp: ago(10),
  sessionId,
  cwd: "/home/me/proj",
  message: { id: `m${++n}`, model: "claude-opus-5-5", usage: { input_tokens: 1000, output_tokens: 100 }, content: [] },
  ...extra,
});
const user = (sessionId: string, content: unknown, extra: object = {}) => ({ type: "user", timestamp: ago(20), sessionId, message: { role: "user", content }, ...extra });
const named = (sessionId: string, customTitle: string) => ({ type: "custom-title", customTitle, sessionId });
const generated = (sessionId: string, aiTitle: string) => ({ type: "ai-title", aiTitle, sessionId });

async function titleOf(sources: LogSources, tool: Tool, session: string): Promise<string | null> {
  const reader = new UsageReader(sources);
  await reader.read();
  return (await reader.titles([{ tool, session }]))[0]!;
}
const claudeTitle = async (rows: readonly unknown[]) => titleOf((await home({ "claude/projects/-p/s1.jsonl": rows })).sources, "claude", "s1");

describe("Claude Code titles", () => {
  it("uses the last name set, over a generated one logged later and over the first message", async () => {
    expect(await claudeTitle([user("s1", "please fix the build"), named("s1", "First name"), reply("s1"), named("s1", "Second name"), generated("s1", "Generated")])).toBe("Second name");
  });

  it("uses the last generated name when none was set, and drops a name that was cleared", async () => {
    expect(await claudeTitle([user("s1", "hello"), generated("s1", "One"), generated("s1", "Two"), reply("s1")])).toBe("Two");
    expect(await claudeTitle([user("s1", "hello"), generated("s1", "Generated"), named("s1", "Set"), named("s1", ""), reply("s1")])).toBe("Generated");
  });

  it("falls back to the first message a person typed", async () => {
    const title = await claudeTitle([
      user("s1", "Base directory for this skill: /x", { isMeta: true }),
      user("s1", "This session is being continued from a previous conversation", { isCompactSummary: true }),
      user("s1", "<task-notification>\n<task-id>1</task-id>\n</task-notification>", { origin: { kind: "task-notification" } }),
      user("s1", "a subagent's prompt", { isSidechain: true }),
      user("s1", [{ type: "tool_result", tool_use_id: "t", content: "output" }]),
      user("s1", "<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>"),
      user("s1", '<pasted_content id="5d43">\n# A pasted plan\n</pasted_content>'),
      user("s1", [{ type: "text", text: "<system-reminder>\nYou are in a worktree.\n</system-reminder>" }, { type: "text", text: "Make the nav sticky\n\nand also blue" }], { origin: { kind: "human" } }),
      user("s1", "a later message"),
      reply("s1"),
    ]);
    expect(title).toBe("Make the nav sticky");
  });

  it("has no title when nobody typed anything", async () => {
    expect(await claudeTitle([user("s1", "[Request interrupted by user]"), reply("s1")])).toBeNull();
    expect(await claudeTitle([reply("s1")])).toBeNull();
  });

  it("picks up a new name added since the last read", async () => {
    const { root, sources } = await home({ "claude/projects/-p/s1.jsonl": [user("s1", "hello there"), reply("s1")] });
    const reader = new UsageReader(sources);
    const ask = async () => (await reader.read(), (await reader.titles([{ tool: "claude", session: "s1" }]))[0]);
    expect(await ask()).toBe("hello there");
    await appendFile(join(root, "claude/projects/-p/s1.jsonl"), JSON.stringify(named("s1", "Renamed")) + "\n");
    expect(await ask()).toBe("Renamed");
  });

  it("names a subagent by the task it was launched with, not its parent's title", async () => {
    const { sources } = await home({
      "claude/projects/-p/s1.jsonl": [named("s1", "Parent"), reply("s1")],
      "claude/projects/-p/s1/subagents/agent-a.jsonl": [user("s1", "You are a careful reader. Read it.", { isSidechain: true }), reply("s1", { isSidechain: true })],
      "claude/projects/-p/s1/subagents/agent-a.meta.json": JSON.stringify({ agentType: "web-fetch", description: "Read the pricing page" }),
      "claude/projects/-p/s1/subagents/agent-b.jsonl": [user("s1", "Count the routes", { isSidechain: true }), reply("s1", { isSidechain: true })],
    });
    expect(await titleOf(sources, "claude", "s1:agent-a")).toBe("Read the pricing page");
    expect(await titleOf(sources, "claude", "s1:agent-b")).toBe("Count the routes");
  });
});

describe("Codex and Antigravity titles", () => {
  const codexLog = (id: string) => [
    { timestamp: ago(20), type: "session_meta", payload: { id, cwd: "/home/me/proj" } },
    { timestamp: ago(19), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>\n  <cwd>/home/me/proj</cwd>\n</environment_context>" }] } },
    { timestamp: ago(18), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Add a dark theme" }] } },
    { timestamp: ago(10), type: "token_usage_record", payload: { response_id: "r1", model: "gpt-6.2-sol", usage: { input_tokens: 500, cached_input_tokens: 0, output_tokens: 50 } } },
  ];

  it("uses Codex's thread name, else the first message", async () => {
    const { sources } = await home({
      "codex/session_index.jsonl": [{ id: "c1", thread_name: "Old name" }, { id: "c1", thread_name: "Theme work" }],
      "codex/sessions/2026/12/01/rollout-c1.jsonl": codexLog("c1"),
      "codex/sessions/2026/12/01/rollout-c2.jsonl": codexLog("c2"),
    });
    expect(await titleOf(sources, "codex", "c1")).toBe("Theme work");
    expect(await titleOf(sources, "codex", "c2")).toBe("Add a dark theme");
  });

  it("uses Antigravity's annotation, a child's role, else the first message", async () => {
    const log = (text: string) => [
      { step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", created_at: ago(20), content: text },
      { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", created_at: ago(10), model: "gemini-4-neon-high", input_tokens: 500, output_tokens: 50, tool_calls: [] },
    ];
    const logs = ".system_generated/logs/transcript.jsonl";
    const request = "<USER_REQUEST>\nmake me a banner\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: noon.\n</ADDITIONAL_METADATA>";
    const { sources } = await home({
      "ag/annotations/a1.pbtxt": 'title:"Banner \\"v2\\" caf\\303\\251"  last_user_view_time:{seconds:1}',
      [`ag/brain/a1/${logs}`]: [...log(request), { step_index: 2, type: "GENERIC", created_at: ago(9), content: '{"conversationId":"a2","logAbsoluteUri":"file:///x"}' }],
      "ag/brain/a1/.system_generated/subagents/a2.json": JSON.stringify({ conversationId: "a2", subagentDescriptor: { typeName: "browser", role: "Page Checker" } }),
      [`ag/brain/a2/${logs}`]: log("").slice(1),
      [`ag/brain/a3/${logs}`]: log(request),
    });
    expect(await titleOf(sources, "antigravity", "a1")).toBe('Banner "v2" café');
    expect(await titleOf(sources, "antigravity", "a2")).toBe("Page Checker");
    expect(await titleOf(sources, "antigravity", "a3")).toBe("make me a banner");
  });

  it("skips damaged side files", () => {
    expect(parseCodexIndex('{"id":"a","thread_name":"A"}\nnull\n{"id":"b","thread_na')).toEqual(new Map([["a", "A"]]));
    expect(parseAnnotationTitle("permission_preset:X")).toBeNull();
    expect(parseAnnotationTitle('subtitle:"no"')).toBeNull();
  });
});

describe("title text", () => {
  it("cuts long text at a word and keeps it on one line", () => {
    const title = promptTitle("word ".repeat(100))!;
    expect(title.length).toBeLessThanOrEqual(120);
    expect(title).toMatch(/word…$/);
    expect([...cleanTitle("x".repeat(5000))!]).toHaveLength(MAX_TITLE_CHARS);
    expect(cleanTitle("a\n\tb\u202Ec\u0007")).toBe("a bc");
    expect(cleanTitle(" --- ")).toBeNull();
    expect(cleanTitle({ not: "text" })).toBeNull();
  });

  it("reads past what the agent added", () => {
    expect(promptTitle("<command-name>/review</command-name>\n<command-args>the login page</command-args>")).toBe("the login page");
    expect(promptTitle('[Image #1] @"/tmp/a b.csv" what is this?')).toBe("what is this?");
    expect(promptTitle("Background (from another session):\nThe build is slow.")).toBe("The build is slow.");
    expect(promptTitle("Fix this:")).toBe("Fix this:");
    expect(promptTitle("# AGENTS.md instructions for /x\n\nBe brief.")).toBeNull();
    expect(promptTitle("# Context from my IDE setup:\n\n## Open tabs\n\n## My request for Codex:\nFix the test")).toBe("Fix the test");
    expect(promptTitle("before <system-reminder>never closed, so not trusted")).toBe("before");
    expect(promptTitle("why does <div> not close?")).toBe("why does <div> not close?");
  });

  it("stays quick on a message full of unclosed tags", () => {
    const started = performance.now();
    promptTitle("<a-b ".repeat(200_000));
    promptTitle("<a-b>".repeat(200_000));
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("sessions sent to the page", () => {
  it("hold each agent's own top 8 by dollars and by tokens, while the JSON output keeps the 8 costliest", async () => {
    const files: Record<string, readonly unknown[]> = {};
    for (let i = 0; i < 10; i++) {
      const usage = { input_tokens: 1_000_000 + i, output_tokens: 1000 };
      files[`claude/projects/-p/big${i}.jsonl`] = [reply(`big${i}`, { message: { id: `big${i}`, model: "claude-opus-5-5", usage, content: [] } })];
    }
    // More tokens than any other Claude session, but nearly all read from cache, so it costs the least.
    files["claude/projects/-p/cached.jsonl"] = [
      reply("cached", { message: { id: "cached", model: "claude-opus-5-5", usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 2_000_000 }, content: [] } }),
    ];
    files["codex/sessions/2026/12/01/rollout-small.jsonl"] = [
      { timestamp: ago(20), type: "session_meta", payload: { id: "small", cwd: "/home/me/proj" } },
      { timestamp: ago(10), type: "token_usage_record", payload: { response_id: "r1", model: "gpt-6.2-sol", usage: { input_tokens: 500, cached_input_tokens: 0, output_tokens: 50 } } },
    ];
    const { sources } = await home(files);
    const ids = (d: Awaited<ReturnType<typeof loadUsage>>) => d.insights.sessions.map((s) => s.session);
    const json = ids(await loadUsage("7d", { sources }));
    expect(json).toHaveLength(8);
    expect(json).not.toContain("small");
    const page = ids(await loadUsage("7d", { sources, forPage: true }));
    expect(page.slice(0, 8)).toEqual(json);
    expect(page).toContain("small");
    expect(page).toContain("cached");
  });
});

describe("titles stay on the page", () => {
  it("are left out of usage --json, the terminal reports and the JSON export", async () => {
    const { sources } = await home({ "claude/projects/-p/s1.jsonl": [user("s1", "private words"), named("s1", "Private name <b>x</b>"), reply("s1")] });
    const data = await loadUsage("7d", { sources });
    for (const text of [JSON.stringify(data), formatUsage(data), formatUsageCompact(data)]) expect(text).not.toMatch(/private/i);

    const server = createServer((req, res) => handleInternal(req, res, { path: "", all: () => [] }, { proxy: false }, { sources }));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/_inferencache/usage?range=7d`;
      expect(await (await fetch(base)).text()).not.toMatch(/private/i);
      const page = (await (await fetch(`${base}&page=1`)).json()) as typeof data;
      expect(page.insights.sessions[0]!.title).toBe("Private name <b>x</b>"); // As logged: the page renders it as text.
      expect(JSON.stringify(page)).not.toContain("private words");
    } finally {
      server.close();
    }
  });
});

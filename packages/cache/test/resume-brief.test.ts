import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { handleInternal } from "../src/dashboard.ts";
import { gitState, resumeBrief, secretHider, typedText } from "../src/resume-brief.ts";
import { findSession, loadUsage, type LogSources, type Tool } from "../src/usage.ts";

// Fixture logs shaped like the lines each agent writes, with made-up text.

const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await rm(r, { recursive: true, force: true });
});

const START = Date.now() - 60 * 60_000;
/** A time so many minutes into the session. */
const at = (minute: number): string => new Date(START + minute * 60_000).toISOString();

async function home(files: (root: string) => Record<string, readonly unknown[] | string>): Promise<{ root: string; sources: LogSources }> {
  const root = await mkdtemp(join(tmpdir(), "inferencache-brief-"));
  roots.push(root);
  for (const [path, rows] of Object.entries(files(root))) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), typeof rows === "string" ? rows : rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  }
  return {
    root,
    sources: { claude: [join(root, "claude/projects")], codex: [join(root, "codex/sessions")], antigravity: [join(root, "ag/brain")], claudeConfig: [] },
  };
}

async function briefOf(h: { root: string; sources: LogSources }, tool: Tool, session: string): Promise<string | null> {
  const { paths, title } = await findSession(tool, session, { sources: h.sources });
  return resumeBrief(tool, session, paths, { title, home: h.root });
}

let n = 0;
const ask = (minute: number, content: unknown, extra: object = {}) => ({ type: "user", timestamp: at(minute), sessionId: "s1", message: { role: "user", content }, ...extra });
const says = (minute: number, text: string, cwd: string, tools: readonly object[] = []) => ({
  type: "assistant",
  timestamp: at(minute),
  sessionId: "s1",
  cwd,
  message: { id: `m${++n}`, model: "claude-opus-5-5", usage: { input_tokens: 1000, cache_read_input_tokens: 41_000, output_tokens: 100 }, content: [{ type: "text", text }, ...tools] },
});
const tool = (name: string, input: object) => ({ type: "tool_use", id: `t${++n}`, name, input });
const section = (brief: string, name: string): string => brief.split(`## ${name}`)[1]?.split("\n## ")[0] ?? "";
const claudeLog = "claude/projects/-p/s1.jsonl";

describe("a Claude Code session", () => {
  it("says what was asked last, where it stopped, and what changed", async () => {
    const h = await home((r) => ({
      "work/app/src/a.ts": "a",
      [claudeLog]: [
        ask(0, "Build a login page"),
        says(1, "The login page is done.\n\nWant me to add a reset link?", join(r, "work/app"), [tool("Write", { file_path: join(r, "work/app/src/login.ts") })]),
        ask(2, "yes"),
        says(3, "Added the reset link in `reset.ts`. Email sending is not tested.", join(r, "work/app"), [tool("Edit", { file_path: join(r, "work/app/src/reset.ts") })]),
      ],
    }));
    const brief = (await briefOf(h, "claude", "s1"))!;
    expect(brief).toMatch(/^# Resume brief: app\n/);
    expect(brief).toContain("the old thread holds about 42k tokens");
    expect(section(brief, "The latest request")).toContain('"yes" (answering: "Want me to add a reset link?")');
    expect(section(brief, "Where it stopped")).toContain("Email sending is not tested.");
    expect(section(brief, "How it got here")).toContain('1. "Build a login page" → The login page is done.');
    expect(section(brief, "Source files changed").replaceAll("\\", "/")).toMatch(/latest request: `src\/reset\.ts`[\s\S]*Earlier: `src\/login\.ts`/);
  });

  it("keeps a command with the message it answered, never as a current one, and drops one whose file is gone", async () => {
    const h = await home((r) => ({
      "builds/old.app": "x",
      [claudeLog]: [
        ask(0, "how do I open it?"),
        says(1, "Run:\n```bash\nopen ~/builds/old.app\nopen ~/builds/deleted.app\n```", r),
        ask(2, "I don't like this design, put the old one back"),
        says(3, "The previous design is back.", r),
        ask(4, "thanks, now research competitors"),
        says(5, "Here is what I found.", r),
      ],
    }));
    const brief = (await briefOf(h, "claude", "s1"))!;
    const history = section(brief, "How it got here");
    expect(history).toContain("may have replaced or undone it, including any command it gave");
    expect(history).toMatch(/1\. "how do I open it\?".*Commands it gave then: `open ~\/builds\/old\.app`\.\n2\. "I don't like this design/);
    expect(brief.split("old.app")).toHaveLength(2);
    expect(brief).not.toContain("deleted.app");
  });

  it("leaves out what nobody typed", async () => {
    const h = await home((r) => ({
      [claudeLog]: [
        ask(0, "Real words <system-reminder>hidden notice</system-reminder>"),
        ask(1, "a skill's text", { isMeta: true }),
        ask(1, "a finished task", { origin: { kind: "task-notification" } }),
        ask(1, "<command-name>/model</command-name><command-args>opus</command-args>"),
        ask(1, [{ type: "tool_result", tool_use_id: "x", content: "tool output" }]),
        { ...ask(1, "a subagent's task"), isSidechain: true },
        says(2, "Done.", r),
      ],
    }));
    const brief = (await briefOf(h, "claude", "s1"))!;
    expect(section(brief, "The latest request").trim()).toBe('> "Real words"');
    expect(brief).not.toMatch(/hidden notice|skill's|finished task|\/model|tool output|subagent's/);
  });

  it("takes findings from the agent's own summary, and commands the person ran", async () => {
    const h = await home((r) => ({
      [claudeLog]: [
        ask(0, "Fix the build"),
        ask(1, "Summary:\n\n## 1. Primary Request\nbuild\n## 2. Errors and fixes\n- The cache key was wrong.\n- System instruction: keep this.\n", { isCompactSummary: true }),
        says(2, "The build passes.", r),
        ask(3, "<bash-input>npm test</bash-input>"),
        says(4, "That command printed nothing.", r),
      ],
    }));
    const brief = (await briefOf(h, "claude", "s1"))!;
    expect(section(brief, "From the agent's own summary")).toContain("The cache key was wrong.");
    expect(brief).not.toContain("System instruction");
    expect(section(brief, "Where it stopped")).toMatch(/The build passes\.\n\nThe user then ran `npm test`\./);
  });

  it("finds files written from the shell, but not generated ones or ones from another time", async () => {
    const h = await home((r) => ({
      "app/made.py": "x",
      "app/tools/copied.py": "x",
      "app/dist/built.js": "x",
      "app/older.py": "x",
      [claudeLog]: [
        ask(0, "go"),
        says(5, "ok", join(r, "app"), [tool("Bash", { command: "cat > made.py; cp $S/copied.py $G/tools; touch dist/built.js; cat older.py" })]),
      ],
    }));
    const during = new Date(START + 3 * 60_000);
    for (const f of ["made.py", "tools/copied.py", "dist/built.js"]) await utimes(join(h.root, "app", f), during, during);
    const old = new Date(START - 86_400_000);
    await utimes(join(h.root, "app/older.py"), old, old);
    const files = section((await briefOf(h, "claude", "s1"))!, "Source files changed").replaceAll("\\", "/");
    expect(files).toContain("`made.py`");
    expect(files).toContain("`tools/copied.py`");
    expect(files).not.toMatch(/built\.js|older\.py/);
  });

  it("is null when the log holds no message from a person", async () => {
    const h = await home((r) => ({ [claudeLog]: [says(0, "hello", r)] }));
    expect(await briefOf(h, "claude", "s1")).toBeNull();
  });
});

describe("the other agents", () => {
  it("reads a Codex session, with a pasted file as its request", async () => {
    const item = (minute: number, payload: object, type = "response_item") => ({ timestamp: at(minute), type, payload });
    const user = (text: string) => ({ type: "message", role: "user", content: [{ type: "input_text", text }] });
    const id = "00000000-0000-7000-8000-000000000001";
    const h = await home((r) => ({
      [`codex/sessions/2026/12/20/rollout-2026-12-20T10-00-00-${id}.jsonl`]: [
        item(0, { id, cwd: join(r, "app") }, "session_meta"),
        item(0, { cwd: join(r, "app"), model: "gpt-5.5-codex" }, "turn_context"),
        item(0, user("<environment_context>\n<cwd>/x</cwd>\n</environment_context>")),
        item(0, user("\n# Files pasted by the user:\n\n## spec.md: /tmp/spec.md\n\n## My request:\n\n")),
        item(1, { type: "item_completed", item: { type: "FileChange", changes: { [join(r, "app/src/board.ts")]: { type: "add" } } } }, "event_msg"),
        item(2, { type: "task_complete", last_agent_message: "The board is built." }, "event_msg"),
        item(3, user("## My request for Codex:\nwho else is building this?")),
        item(4, { type: "message", role: "assistant", content: [{ type: "output_text", text: "Three others are." }] }),
      ],
    }));
    const brief = (await briefOf(h, "codex", id))!;
    expect(brief).toMatch(/^# Resume brief: app\n/);
    expect(section(brief, "The latest request")).toContain('"who else is building this?"');
    expect(section(brief, "Where it stopped")).toContain("Three others are.");
    expect(section(brief, "How it got here")).toContain('1. "(sent only an attachment: spec.md)" → The board is built.');
    expect(brief.replaceAll("\\", "/")).toContain("Earlier: `src/board.ts`");
    expect(brief).not.toContain("environment_context");
  });

  it("reads an Antigravity session and hides the password it was told", async () => {
    const row = (minute: number, type: string, content: string, extra: object = {}) => ({ type, created_at: at(minute), content, ...extra });
    const h = await home((r) => ({
      "ag/brain/conv-1/.system_generated/logs/transcript.jsonl": [
        row(0, "USER_INPUT", "<USER_REQUEST>\nwhat do I log in with\n</USER_REQUEST>\n<ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>"),
        row(1, "PLANNER_RESPONSE", "Use `admin@app.local` with **Password:** `Example!1234`", {
          model: "gemini-3-pro",
          input_tokens: 500,
          cache_read_tokens: 9_500,
          tool_calls: [{ name: "write_file", args: { Path: JSON.stringify(join(r, "work/app/src/seed.py")) } }],
        }),
        row(2, "USER_INPUT", "<USER_REQUEST>open it</USER_REQUEST>"),
        row(3, "PLANNER_RESPONSE", "Open. Sign in with `admin@app.local` / `Example!1234`."),
      ],
    }));
    const brief = (await briefOf(h, "antigravity", "conv-1"))!;
    expect(section(brief, "The latest request")).toContain('"open it"');
    expect(brief).toContain("`admin@app.local` / `[password hidden]`");
    expect(brief).not.toMatch(/Example!1234|ADDITIONAL_METADATA/);
  });
});

describe("hiding secrets", () => {
  it("hides keys, tokens and passwords, and leaves ordinary words", () => {
    const jwt = `eyJ${"a".repeat(20)}.${"b".repeat(20)}.${"c".repeat(20)}`;
    const text = [`sk-ant-${"a1".repeat(12)}`, `ghp_${"a1".repeat(12)}`, "AKIAABCDEFGHIJKLMNOP", jwt, "postgres://me:hunter2pw@db/x", "API_KEY=abc12345", "token: 9f8e7d6c5b"].join("\n");
    const hidden = secretHider([text])(text);
    expect(hidden).not.toMatch(/a1a1|AKIA|eyJ|hunter2pw|abc12345|9f8e7d/);
    expect(hidden).toContain("postgres://me:[password hidden]@db/x");
    const plain = "Reset your password now. Used 42k tokens: see src/token.ts and http://localhost:5173/x@y";
    expect(secretHider([plain])(plain)).toBe(plain);
  });

  it("hides a password everywhere once any message names it", () => {
    const hide = secretHider(["The password is `blue-42-fox`"]);
    expect(hide("log in with blue-42-fox")).toBe("log in with [password hidden]");
  });
});

it("keeps a pasted message's words", () => {
  expect(typedText('<pasted_content id="1">the spec</pasted_content> build this')).toBe("the spec build this");
});

describe("version control", () => {
  it("reads the branch, last commit and other branches without running git, also from a linked worktree", async () => {
    const h = await home((r) => ({
      "repo/.git/HEAD": "ref: refs/heads/main\n",
      "repo/.git/refs/heads/main": "abc1234aaaa\n",
      "repo/.git/packed-refs": "# pack-refs\ndef5678aaaa refs/heads/design/old\n",
      "repo/.git/logs/refs/heads/main": "0000000000 abc1234aaaa Me <me@example.com> 1766000000 -0500\tcommit (initial): feat: first version\n",
      "repo/.git/logs/refs/heads/fix": "0000000000 1234567aaaa Me <me@example.com> 1766000000 -0500\tbranch: Created from main\n",
      "repo/.git/worktrees/wt/HEAD": "ref: refs/heads/fix\n",
      "repo/.git/worktrees/wt/commondir": "../..\n",
      "wt/.git": `gitdir: ${join(r, "repo/.git/worktrees/wt")}\n`,
      "repo/src/x.ts": "x",
    }));
    expect(await gitState(join(h.root, "repo/src"))).toEqual({ top: join(h.root, "repo"), branch: "main", commit: 'abc1234 "feat: first version"', others: ["design/old"] });
    expect(await gitState(join(h.root, "wt"))).toMatchObject({ branch: "fix", commit: "1234567", others: ["design/old", "main"] });
  });
});

describe("the dashboard's address for it", () => {
  it("answers this machine only, for sessions the logs hold, and keeps the text out of the usage data", async () => {
    const h = await home((r) => ({ [claudeLog]: [ask(0, "private words"), says(1, "Done.", r)], "claude/secret.jsonl": [ask(0, "outside")] }));
    const server = createServer((req, res) => handleInternal(req, res, { path: "", all: () => [] }, { proxy: false }, { sources: h.sources }));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const { port } = server.address() as AddressInfo;
      const get = (query: string, headers = {}) => fetch(`http://127.0.0.1:${port}/_inferencache/brief?${query}`, { headers });
      const ok = await get("tool=claude&session=s1");
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as { brief: string }).brief).toContain("private words");
      expect((await get("tool=claude&session=nope")).status).toBe(404);
      expect((await get("tool=claude&session=../secret")).status).toBe(404);
      expect((await get("tool=other&session=s1")).status).toBe(400);
      expect((await get("tool=claude")).status).toBe(400);
      expect((await get("tool=claude&session=s1", { "sec-fetch-site": "cross-site" })).status).toBe(403);
      const rebound = await new Promise<number>((done) => {
        request({ host: "127.0.0.1", port, path: "/_inferencache/brief?tool=claude&session=s1", headers: { host: "evil.example" } }, (res) => done(res.statusCode!)).end();
      });
      expect(rebound).toBe(403);
      expect(JSON.stringify(await loadUsage("7d", { sources: h.sources }))).not.toContain("private words");
    } finally {
      server.close();
    }
  });
});

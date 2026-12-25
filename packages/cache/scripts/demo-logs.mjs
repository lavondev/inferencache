// Writes 30 days of made-up Claude Code, Codex and Antigravity logs into a folder laid out like a home directory, so
// the dashboard can be shown, screenshotted or recorded without anyone's real projects in it. Every project, session
// and number here is invented; the output is the same on every run for the same day.
//
//   node packages/cache/scripts/demo-logs.mjs /tmp/inferencache-demo
//   HOME=/tmp/inferencache-demo npx @inferencache/cache dashboard --open

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const out = process.argv[2];
if (!out) {
  console.error("Usage: node demo-logs.mjs <folder>   (the folder is emptied first)");
  process.exit(1);
}
const home = resolve(out);
rmSync(home, { recursive: true, force: true });

// A small seeded generator, so the demo looks the same each time.
let seed = 20261217;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const between = (lo, hi) => Math.round(lo + rand() * (hi - lo));
const pick = (list) => list[Math.floor(rand() * list.length)];
const chance = (p) => rand() < p;

const SEC = 1000;
const MIN = 60 * SEC;
const DAY = 24 * 60 * MIN;
const today = new Date();
today.setHours(0, 0, 0, 0);

const PROJECTS = ["acme-web", "support-bot", "billing-api", "docs-site"];
const BRANCHES = { "acme-web": ["main", "feat/checkout", "fix/nav"], "support-bot": ["main", "feat/handoff"], "billing-api": ["main", "feat/invoices"], "docs-site": ["main"] };
const FILES = {
  "acme-web": ["src/app/page.tsx", "src/components/Cart.tsx", "src/lib/api.ts", "package.json"],
  "support-bot": ["bot/router.py", "bot/prompts.py", "tests/test_router.py"],
  "billing-api": ["src/invoices.ts", "src/db/schema.ts", "src/routes.ts"],
  "docs-site": ["content/guide.md", "astro.config.mjs"],
};
const TITLES = {
  "acme-web": ["Checkout page redesign", "Fix mobile nav overlap", "Cart totals off by a cent", "Speed up product page"],
  "support-bot": ["Route refunds to a human", "Rewrite handoff prompts", "Flaky router tests"],
  "billing-api": ["Invoice PDF export", "Add tax columns to schema", "Retry failed webhooks"],
  "docs-site": ["Rewrite the quickstart guide", "Broken links in the API reference"],
};
// Titles use a count of their own rather than the generator, so adding them left every number as it was.
let titled = 0;
const titleFor = (project) => TITLES[project][titled++ % TITLES[project].length];
const iso = (ms) => new Date(ms).toISOString();
const files = new Map();
const write = (path, rows) => files.set(join(home, path), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");

/** Start times for a day's sessions: more on weekdays, during working hours. */
function sessionStarts(day, perDay) {
  const weekday = new Date(day).getDay() % 6 !== 0;
  const n = weekday ? perDay : Math.max(0, perDay - 2);
  return Array.from({ length: between(Math.max(0, n - 1), n + 1) }, () => day + between(9 * 60, 19 * 60) * MIN).sort((a, b) => a - b);
}

/**
 * One session's turns: context grows each turn and is read back from cache, unless the session sat idle past the
 * 5-minute cache window, or the prompt's shape changed, in which case the whole context is written again.
 */
function turns(start, count) {
  const list = [];
  let t = start;
  let context = between(16_000, 24_000);
  for (let i = 0; i < count; i++) {
    const idle = i > 0 && chance(0.06);
    const reshaped = i > 0 && !idle && chance(0.015);
    t += idle ? between(7, 40) * MIN : between(15, 95) * SEC;
    const added = between(1_500, 11_000);
    const broke = idle || reshaped;
    list.push({
      t,
      read: i === 0 || broke ? 0 : context,
      written: i === 0 || broke ? context + added : added,
      fresh: between(2, 900),
      output: between(250, 2_600),
      thinking: between(2, 30) * SEC,
      exec: between(1, 25) * SEC,
      failed: chance(0.05),
    });
    context += added;
  }
  return list;
}

/** What each made-up session was asked and how it ended, for its resume brief. */
const REQUEST = "Can you find out why this is slow and fix it?";
const CLOSING = "The slow part was a lookup that ran once per row. It now runs once per page, and the tests pass. I haven't checked it with production-sized data.";

// ---- Claude Code: ~/.claude/projects/<project>/<session>.jsonl --------------------------------------------------------

let n = 0;
for (let d = 29; d >= 0; d--) {
  const day = today.getTime() - d * DAY;
  for (const start of sessionStarts(day, 3)) {
    const project = pick(PROJECTS);
    const cwd = join(home, "code", project);
    const session = `demo-cc-${++n}`;
    const branch = pick(BRANCHES[project]);
    const rows = [{ type: "user", timestamp: iso(start - 5 * SEC), sessionId: session, cwd, gitBranch: branch, message: { role: "user", content: n % 4 === 0 ? "The checkout tests fail on CI but pass locally, can you find out why?" : "Pick up where we left off." } }];
    // Every fourth session has no title, so the dashboard falls back to its first message.
    if (n % 4 !== 0) rows.push({ type: "custom-title", customTitle: titleFor(project), sessionId: session });
    const list = turns(start, between(8, 34));
    for (const [i, turn] of list.entries()) {
      const id = `${session}-t${i}`;
      const file = join(cwd, pick(FILES[project]));
      const tool = pick(["Read", "Read", "Edit", "Bash", "Grep"]);
      const input = tool === "Bash" ? { command: pick(["npm test", "npm run build", "git status"]) } : tool === "Grep" ? { pattern: "TODO", path: cwd } : { file_path: file };
      rows.push({
        type: "assistant",
        timestamp: iso(turn.t),
        sessionId: session,
        cwd,
        gitBranch: branch,
        requestId: `req-${id}`,
        thinkingDurationMs: turn.thinking,
        message: {
          id: `msg-${id}`,
          model: chance(0.85) ? "claude-opus-5-5" : "claude-sonnet-5-5",
          usage: {
            input_tokens: turn.fresh,
            output_tokens: turn.output,
            cache_read_input_tokens: turn.read,
            cache_creation_input_tokens: turn.written,
            cache_creation: { ephemeral_5m_input_tokens: turn.written, ephemeral_1h_input_tokens: 0 },
          },
          content: [...(i === list.length - 1 ? [{ type: "text", text: CLOSING }] : []), { type: "tool_use", id: `tu-${id}`, name: tool, input }],
        },
      });
      const result = turn.failed ? (tool === "Edit" ? "String to replace not found in file." : "Command failed with exit code 1") : "ok\n".repeat(between(5, 400));
      rows.push({
        type: "user",
        timestamp: iso(turn.t + turn.exec),
        sessionId: session,
        cwd,
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: `tu-${id}`, is_error: turn.failed, content: result }] },
      });
    }
    write(`.claude/projects/-code-${project}/${session}.jsonl`, rows);
  }
}

// ---- Codex: ~/.codex/sessions/<date>/rollout-<id>.jsonl ---------------------------------------------------------------

const codexIndex = [];
for (let d = 29; d >= 0; d--) {
  const day = today.getTime() - d * DAY;
  for (const start of sessionStarts(day, 2)) {
    const project = pick(PROJECTS);
    const cwd = join(home, "code", project);
    const id = `demo-cx-${++n}`;
    codexIndex.push({ id, thread_name: titleFor(project), updated_at: iso(start) });
    const model = pick(["gpt-6.2-sol", "gpt-6.2-sol", "gpt-5.3-codex"]);
    const rows = [
      { timestamp: iso(start), type: "session_meta", payload: { id, cwd, source: "cli", git: { branch: pick(BRANCHES[project]) } } },
      { timestamp: iso(start), type: "turn_context", payload: { model, cwd } },
      { timestamp: iso(start), type: "event_msg", payload: { type: "task_started" } },
      { timestamp: iso(start), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: REQUEST }] } },
    ];
    let last = start;
    for (const [i, turn] of turns(start, between(6, 26)).entries()) {
      const call = `${id}-c${i}`;
      const script = pick(["npm test", "cat " + pick(FILES[project]), "rg TODO src", "npm run lint"]);
      rows.push({ timestamp: iso(turn.t - turn.exec - 2 * SEC), type: "response_item", payload: { type: "custom_tool_call", call_id: call, name: "exec", input: script } });
      rows.push({
        timestamp: iso(turn.t - 2 * SEC),
        type: "event_msg",
        payload: { type: "item_completed", item: { type: "CommandExecution", id: `${call}-x`, command: ["/bin/zsh", "-lc", script], cwd, status: turn.failed ? "failed" : "completed", aggregated_output: turn.failed ? "1 failed" : "ok", exit_code: turn.failed ? 1 : 0 } },
      });
      rows.push({ timestamp: iso(turn.t - SEC), type: "response_item", payload: { type: "custom_tool_call_output", call_id: call, output: [{ type: "input_text", text: `Script completed\nWall time ${turn.exec / SEC} seconds\nOutput:\nok\n` }] } });
      last = turn.t;
      const prompt = turn.read + turn.written + turn.fresh;
      rows.push({ timestamp: iso(turn.t), type: "token_usage_record", payload: { response_id: `${id}-r${i}`, usage: { input_tokens: prompt, cached_input_tokens: turn.read, output_tokens: turn.output } } });
    }
    rows.push({ timestamp: iso(last), type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: CLOSING }] } });
    const date = new Date(start);
    const folder = `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`;
    write(`.codex/sessions/${folder}/rollout-${id}.jsonl`, rows);
  }
}
const sessionLogs = files.size;
write(".codex/session_index.jsonl", codexIndex);

let antigravityLogs = 0;

// ---- Antigravity: ~/.gemini/antigravity/brain/<conversation>/.system_generated/logs/transcript.jsonl ------------------

for (let d = 29; d >= 0; d--) {
  const day = today.getTime() - d * DAY;
  for (const start of sessionStarts(day, 2)) {
    const id = `demo-ag-${++n}`;
    const rows = [{ step_index: 0, type: "USER_INPUT", status: "DONE", created_at: iso(start - 5 * SEC), content: `<USER_REQUEST>\n${REQUEST}\n</USER_REQUEST>` }];
    let step = 0;
    const list = turns(start, between(6, 30));
    for (const turn of list) {
      const tool = pick(["view_file", "view_file", "replace_file_content", "run_command", "grep_search"]);
      rows.push({
        step_index: ++step,
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: iso(turn.t),
        model: pick(["gemini-4-neon-high", "gemini-4-neon-high", "gemini-4-carbon"]),
        input_tokens: turn.written + turn.fresh,
        cache_read_tokens: turn.read,
        output_tokens: turn.output,
        ...(turn === list.at(-1) ? { content: CLOSING } : {}),
        tool_calls: [{ name: tool, args: {} }],
      });
      rows.push(
        turn.failed
          ? { step_index: ++step, type: "GENERIC", status: "ERROR", created_at: iso(turn.t + turn.exec), error: "no edits were applied; target content not found", content: "Encountered error in step execution" }
          : { step_index: ++step, type: "GENERIC", status: "DONE", created_at: iso(turn.t + turn.exec), content: "ok" },
      );
    }
    write(`.gemini/antigravity/brain/${id}/.system_generated/logs/transcript.jsonl`, rows);
    files.set(join(home, `.gemini/antigravity/annotations/${id}.pbtxt`), `title:"${titleFor(PROJECTS[n % PROJECTS.length])}"\n`);
    antigravityLogs++;
  }
}

for (const [path, text] of files) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
console.log(`Wrote ${sessionLogs + antigravityLogs} made-up session logs to ${home}`);
console.log(`Open them with: HOME=${home} npx @inferencache/cache dashboard --open`);

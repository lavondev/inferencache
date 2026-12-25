// Runs an installed copy of the CLI the way a new user would, on whatever OS and Node version runs this script:
// help, the compact card and JSON over made-up logs, and the dashboard with every asset it loads. CI runs it on the
// packed tarball, so it tests what npm would ship. Exits non-zero, saying what failed, on any problem.
//
//   node packages/cache/scripts/smoke.mjs <path to installed dist/cli.js> <folder from demo-logs.mjs>

import { spawn, spawnSync } from "node:child_process";
import { request } from "node:http";

const [cli, home] = process.argv.slice(2);
if (!cli || !home) {
  console.error("Usage: node smoke.mjs <cli.js> <demo home>");
  process.exit(1);
}
// os.homedir() reads HOME on macOS and Linux and USERPROFILE on Windows.
const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: "", CODEX_HOME: "", ANTIGRAVITY_HOME: "", NO_COLOR: "1" };
let failed = 0;
const check = (ok, what, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n${detail}` : ""}`);
  if (!ok) failed++;
};
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { env, encoding: "utf8", timeout: 120_000 });
const noStack = (text) => !/\n\s+at .+:\d+:\d+/.test(text);

const help = run("--help");
check(help.status === 0 && help.stdout.includes("inferencache dashboard"), "--help", help.stderr);

const card = run("usage", "--compact", "--range", "30d");
const text = card.stdout + card.stderr;
check(card.status === 0, "usage --compact exits 0", text);
for (const agent of ["Claude Code", "Codex", "Antigravity"]) check(text.includes(agent), `card lists ${agent}`, text);
check(text.includes("Parse health: ok"), "card reports parse health ok", text);
check(!/ExperimentalWarning/.test(text) && noStack(text), "card prints no warnings or stack traces", text);

const json = run("usage", "--json", "--range", "30d");
let data = null;
try {
  data = JSON.parse(json.stdout);
} catch {}
check(json.status === 0 && data !== null && data.tools?.length === 3, "usage --json is JSON with three agents", json.stdout.slice(0, 400) + json.stderr);

// Commands that aren't released yet are refused in a line, not run.
for (const hidden of ["start", "report"]) {
  const r = run(hidden);
  check(r.status !== 0 && r.stderr.includes(`Unknown command: ${hidden}`) && noStack(r.stderr), `${hidden} is not available`, r.stderr);
}

// The dashboard: start it, load the page and everything the page loads, then stop it.
const port = 18788;
const server = spawn(process.execPath, [cli, "dashboard", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
server.stdout.on("data", (b) => (log += b));
server.stderr.on("data", (b) => (log += b));
const base = `http://127.0.0.1:${port}`;
try {
  const deadline = Date.now() + 30_000;
  while (!log.includes("URL:") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  check(log.includes(`localhost:${port}/dashboard`), "dashboard starts", log);
  const page = await fetch(`${base}/dashboard`);
  const html = await page.text();
  check(page.status === 200 && html.includes("<"), "dashboard page loads", String(page.status));
  const assets = [...html.matchAll(/(?:src|href)="(\/_inferencache\/[^"]+)"/g)].map((m) => m[1]);
  check(assets.length > 0, "page references its assets", html.slice(0, 400));
  for (const path of new Set(assets)) {
    const res = await fetch(base + path);
    check(res.status === 200, `asset ${path}`, String(res.status));
  }
  const usage = await fetch(`${base}/_inferencache/usage?range=30d`);
  const body = await usage.json().catch(() => null);
  check(usage.status === 200 && body?.tools?.length === 3, "dashboard reads the logs", JSON.stringify(body)?.slice(0, 400));
  // fetch drops a Host header it is given, so this one goes through node:http.
  const shown = await (await fetch(`${base}/_inferencache/usage?range=30d&page=1`)).json();
  for (const tool of ["claude", "codex", "antigravity"]) {
    const s = shown.insights.sessions.find((x) => x.tool === tool);
    const res = await fetch(`${base}/_inferencache/brief?${new URLSearchParams({ tool, session: s?.session ?? "" })}`);
    const { brief } = await res.json();
    check(res.status === 200 && brief?.startsWith("# Resume brief: "), `resume brief for ${tool}`, `${res.status} ${s?.session}`);
  }
  for (const path of ["/_inferencache/data", "/_inferencache/report"]) {
    const res = await fetch(base + path);
    check(res.status === 404, `${path} is not served`, String(res.status));
  }
  const foreign = await new Promise((done, fail) =>
    request({ host: "127.0.0.1", port, path: "/_inferencache/usage", headers: { host: "evil.example" } }, (res) => {
      res.resume();
      done(res.statusCode);
    }).on("error", fail).end()
  );
  check(foreign === 403, "dashboard refuses other hostnames", String(foreign));
  check(!/ExperimentalWarning/.test(log) && noStack(log), "dashboard prints no warnings or stack traces", log);
} catch (err) {
  check(false, "dashboard", String(err?.stack ?? err));
} finally {
  server.kill();
}

console.log(failed === 0 ? `\nAll checks passed on Node ${process.version}, ${process.platform}.` : `\n${failed} check(s) failed on Node ${process.version}, ${process.platform}.`);
process.exit(failed === 0 ? 0 : 1);

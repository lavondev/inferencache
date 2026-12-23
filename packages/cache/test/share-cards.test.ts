import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { DOTS, isSampleData, shareCards } from "../dashboard/share-cards.ts";
import { defaultSources, loadUsage, type UsageData } from "../src/usage.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tempHome = () => {
  const home = mkdtempSync(join(tmpdir(), "share-"));
  dirs.push(home);
  return home;
};

const NOW = new Date(2026, 11, 20, 12);
const MIN = 60_000;

/** One Claude Code session: a warm turn, a 37-minute pause, then the whole context written again. */
async function realData(plan = 20): Promise<UsageData> {
  const home = tempHome();
  const start = NOW.getTime() - 6 * 60 * MIN;
  const turn = (i: number, at: number, read: number, write: number) => ({
    type: "assistant",
    timestamp: new Date(at).toISOString(),
    sessionId: "3f1c-secret-session",
    cwd: join(home, "code/secret-client"),
    gitBranch: "feat/secret-branch",
    requestId: `r${i}`,
    message: {
      id: `m${i}`,
      model: "claude-opus-5-5",
      usage: { input_tokens: 10, output_tokens: 500, cache_read_input_tokens: read, cache_creation_input_tokens: write, cache_creation: { ephemeral_5m_input_tokens: write, ephemeral_1h_input_tokens: 0 } },
      content: [{ type: "text", text: "secret-prompt" }],
    },
  });
  const rows: object[] = [turn(0, start, 0, 100_000)];
  for (let i = 1; i < 40; i++) rows.push(turn(i, start + i * MIN, 100_000 + (i - 1) * 1_000, 1_000));
  rows.push(turn(40, start + 39 * MIN + 37 * MIN, 0, 140_000));
  const file = join(home, ".claude/projects/-code-secret-client/3f1c-secret-session.jsonl");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return loadUsage("30d", { sources: defaultSources({}, home), claudePlanUsd: plan }, NOW);
}

describe("share cards", () => {
  it("counts re-reads, the worst pause and waste from the same totals as the dashboard", async () => {
    const data = await realData();
    const cards = shareCards(data, "all");
    const byId = Object.fromEntries(cards.map((c) => [c.id, c]));
    const t = data.tools.find((x) => x.tool === "claude")!.totals;
    const fresh = t.input + t.output + t.cacheWrite;
    const { visual } = byId.reread!;
    expect(byId.reread!.figure).toBe(`${Math.round((100 * t.cacheRead) / (t.cacheRead + fresh))}%`);
    expect(visual).toEqual({ kind: "dots", total: DOTS, lit: Math.round((DOTS * fresh) / (t.cacheRead + fresh)) });
    expect(byId.pause!.claim).toBe("tokens sent again at full price after one 37-minute break");
    expect(byId.pause!.caption).toContain("alone for 37 minutes");
    expect(byId.waste!.visual).toMatchObject({ kind: "bars", rows: [{ label: "Paused 5+ minutes", tone: "accent" }] });
  });

  it("never carries a project, path, branch, session or prompt", async () => {
    const text = JSON.stringify(shareCards(await realData(), "all"));
    expect(text).not.toMatch(/secret/);
  });

  it("shows a plan only when the work was worth at least twice its price", async () => {
    const cheap = shareCards(await realData(1), "all").find((c) => c.id === "plan");
    expect(cheap?.visual).toMatchObject({ kind: "blocks", runs: [{ tone: "ink", count: 1 }, { tone: "signal" }] });
    expect(shareCards(await realData(200), "all").some((c) => c.id === "plan")).toBe(false);
  });

  it("offers nothing for an agent that did no work", async () => {
    expect(shareCards(await realData(), "codex")).toEqual([]);
  });

  it("marks the demo script's logs as sample data, and real logs not", async () => {
    const home = tempHome();
    execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/demo-logs.mjs", import.meta.url)), home]);
    const demo = await loadUsage("30d", { sources: defaultSources({}, home) });
    const cards = shareCards(demo, "all");
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.every((c) => c.sample && c.caption.startsWith("Sample data, not real usage."))).toBe(true);
    const real = await realData();
    expect(isSampleData(real)).toBe(false);
    expect(shareCards(real, "all").every((c) => !c.sample)).toBe(true);
  });
});

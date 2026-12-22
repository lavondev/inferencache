import { describe, expect, it } from "vitest";
import type { Usage } from "../src/parse.ts";
import { costByKind, costUsd } from "../src/pricing.ts";
import { type SpendByKind, spendParts } from "../src/session-spend.ts";
import { buildInsights } from "../src/usage-insights.ts";
import type { Tool, UsageEvent } from "../src/usage.ts";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const usage = (u: Partial<Usage>): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, ...u });
const total = (s: SpendByKind): number => s.cacheRead + s.cacheWrite + s.input + s.output;

function session(turns: readonly { model: string | null; usage: Usage }[], tool: Tool = "claude") {
  const events = turns.map((t, i): UsageEvent => {
    const ts = NOW + i * 1000;
    return { tool, ts, model: t.model, usage: t.usage, valueUsd: costUsd(t.model, t.usage, new Date(ts)), session: "s", project: "/p" };
  });
  return buildInsights(events, [], (p) => p).sessions[0]!;
}

describe("what a session's cost went on", () => {
  it("prices each kind at its own rate, with both cache lifetimes under storing", () => {
    const u = usage({ input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite5m: 1_000_000, cacheWrite1h: 1_000_000 });
    expect(costByKind("claude-opus-5-5", u)).toEqual({ cacheRead: 0.2, cacheWrite: 13, input: 4, output: 20 });
    expect(costUsd("claude-opus-5-5", u)).toBeCloseTo(37.2, 10);
    expect(costByKind("some-local-model", u)).toBeNull();
  });

  it("adds up to the session's total when it switched models, each turn at its own model's prices", () => {
    const turns = [
      { model: "claude-opus-5-5", usage: usage({ input: 1200, output: 3400, cacheRead: 56_000, cacheWrite5m: 7800 }) },
      { model: "claude-sonnet-5-5", usage: usage({ input: 900, output: 2100, cacheRead: 64_000, cacheWrite1h: 5300 }) },
      { model: "claude-opus-5-5", usage: usage({ input: 10, output: 800, cacheRead: 71_000, cacheWrite5m: 400, cacheWrite1h: 600 }) },
    ];
    const s = session(turns);
    expect(total(s.spend.usd!)).toBeCloseTo(s.valueUsd, 10);
    expect(s.spend.usd!.output).toBeCloseTo(turns.reduce((sum, t) => sum + costByKind(t.model, usage({ output: t.usage.output }))!.output, 0), 10);
    expect(s.spend.tokens).toEqual({ cacheRead: 191_000, cacheWrite: 14_100, input: 2110, output: 6300 });
    expect(total(s.spend.tokens)).toBe(s.tokens);
    expect(s.spend.unpricedTokens).toBe(0);
  });

  it("has tokens but no dollars for a model with no list price", () => {
    const s = session([{ model: "codex-auto-review", usage: usage({ input: 500, output: 50, cacheRead: 1000 }) }], "codex");
    expect(s.spend).toEqual({ usd: null, tokens: { cacheRead: 1000, cacheWrite: 0, input: 500, output: 50 }, unpricedTokens: 1550 });
  });

  it("counts what the dollars leave out when only some turns had a price", () => {
    const s = session([
      { model: "claude-opus-5-5", usage: usage({ input: 1000, output: 1000 }) },
      { model: "mystery-model", usage: usage({ input: 2000, output: 300 }) },
    ]);
    expect(total(s.spend.usd!)).toBeCloseTo(s.valueUsd, 10);
    expect(total(s.spend.tokens)).toBe(s.tokens);
    expect(s.spend.unpricedTokens).toBe(2300);
  });
});

describe("the parts shown", () => {
  const cents = (by: SpendByKind) => spendParts(by, "usd").reduce((sum, p) => sum + Math.round(p.shown * 100), 0);

  it("add up to the total shown, to the cent", () => {
    expect(spendParts({ cacheRead: 24.862142, cacheWrite: 23.308536, input: 0.00528, output: 13.41108 }, "usd").map((p) => p.shown)).toEqual([24.86, 23.31, 0.01, 13.41]);
    // Each of these would round down on its own, losing a cent.
    expect(cents({ cacheRead: 1.004, cacheWrite: 1.004, input: 1.004, output: 0 })).toBe(301);
    for (let i = 1; i < 500; i++) {
      const by = { cacheRead: i * 0.0337, cacheWrite: i * 0.0171, input: i * 0.00013, output: i * 0.0219 };
      expect(cents(by)).toBe(Math.round(Number(total(by).toFixed(2)) * 100));
    }
  });

  it("leave out kinds the session never used, and leave tokens as they are", () => {
    const by = { cacheRead: 1000, cacheWrite: 0, input: 500, output: 50 };
    expect(spendParts(by, "tokens").map((p) => [p.kind, p.shown])).toEqual([["cacheRead", 1000], ["input", 500], ["output", 50]]);
  });
});

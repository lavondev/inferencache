// Layer 3: property tests with fast-check, on generated datasets. Every invariant in section 10:
// - the starting cost equals the sum of fact costs;
// - card savings add up to total savings, in both scenarios;
// - 0 ≤ savings ≤ starting cost, and low ≤ high;
// - fixes never create tokens except through a declared factor;
// - the total doesn't depend on the order fixes are applied;
// - the same input gives the same report.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { analyze, audit } from "../src/audit";
import { applyInOrder } from "../src/combine/combine";
import { factCost, stateCost, totalCount } from "../src/cost/slices";
import { plainDate } from "../src/model/dates";
import type { Capability, Dataset, UsageFact } from "../src/model/types";
import { largestRemainder, roundRanges, roundTo } from "../src/report/rounding";

const MODELS = [
  { id: "claude-opus-5-5", provider: "anthropic" },
  { id: "claude-sonnet-4-6", provider: "anthropic" },
  { id: "claude-haiku-4-5", provider: "anthropic" },
  { id: "claude-opus-4-8", provider: "anthropic" },
  { id: "gpt-5.4", provider: "openai" },
  { id: "gpt-5.4-mini-2026-03-17", provider: "openai" },
  { id: "gpt-4.1", provider: "openai" },
] as const;
const KEYS = ["nightly-etl", "support-chat", "weekly-digest", "search-api", "worker-7", "service-a", "apikey_01AbCdEfGh", "eval-runner", "data-sync-agent"];

const tokenCount = fc.integer({ min: 0, max: 20_000_000 });

const factArb = fc.record({
  day: fc.integer({ min: 1, max: 28 }),
  model: fc.constantFrom(...MODELS),
  key: fc.constantFrom(...KEYS),
  tier: fc.constantFrom("standard", "standard", "batch"),
  uncached: tokenCount,
  read: tokenCount,
  w5: fc.integer({ min: 0, max: 2_000_000 }),
  output: fc.integer({ min: 0, max: 3_000_000 }),
  requests: fc.integer({ min: 1, max: 50_000 }),
});

type FactSpec = typeof factArb extends fc.Arbitrary<infer T> ? T : never;

function toFact(s: FactSpec, withRequests: boolean): UsageFact {
  const anthropic = s.model.provider === "anthropic";
  return {
    date: plainDate(`2026-09-${String(s.day).padStart(2, "0")}`),
    hour: null,
    provider: s.model.provider,
    account: anthropic ? "anthropic" : "proj_1",
    workspace: anthropic ? "Default" : null,
    apiKey: s.key,
    model: s.model.id,
    serviceTier: s.tier as UsageFact["serviceTier"],
    contextWindow: anthropic ? "0-200k" : null,
    speed: anthropic ? "standard" : null,
    inferenceGeo: anthropic ? "global" : null,
    tokens: [
      { direction: "input", modality: "text", cache: "none", cacheTtl: null, count: s.uncached },
      { direction: "input", modality: "text", cache: "read", cacheTtl: null, count: s.read },
      ...(anthropic ? [{ direction: "input" as const, modality: "text" as const, cache: "write" as const, cacheTtl: "5m" as const, count: s.w5 }] : []),
      { direction: "output", modality: "text", cache: "none", cacheTtl: null, count: s.output },
    ],
    requests: withRequests ? s.requests : null,
    webSearches: 0,
    unknownValues: [],
  };
}

function dataset(specs: FactSpec[], withRequests: boolean, periodDays: number): Dataset {
  const usage = specs.map((s) => toFact(s, withRequests));
  const caps: Capability[] = ["hasTokenUsage", "hasServiceTier", "hasKeyNames"];
  if (withRequests) caps.push("hasRequestCounts");
  return {
    providers: [...new Set(usage.map((f) => f.provider))].sort(),
    usage,
    cost: [],
    usageFromCost: false,
    capabilities: caps,
    coverage: {
      periodStart: "2026-09-01",
      periodEnd: `2026-09-${String(periodDays).padStart(2, "0")}`,
      periodDays,
      periodSource: "file-name",
      daysWithUsage: new Set(specs.map((s) => s.day)).size,
      missingDays: [],
      rows: specs.length,
      rejected: {},
      rejectedRows: 0,
      duplicateDayRows: 0,
    },
    files: [],
    accountNames: {},
    mappingConfirmed: false,
    notices: [],
  };
}

const datasetArb = fc
  .record({ facts: fc.array(factArb, { minLength: 1, maxLength: 40 }), requests: fc.boolean(), days: fc.integer({ min: 28, max: 30 }) })
  .map(({ facts, requests, days }) => dataset(facts, requests, days));

const RUNS = { numRuns: 150 };
const close = (a: number, b: number, rel = 1e-9) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));

describe("property: the starting cost equals the sum of fact costs", () => {
  it("holds for any dataset", () => {
    fc.assert(
      fc.property(datasetArb, (d) => {
        const { init, pricer } = analyze(d);
        const facts = d.usage.reduce((s, f) => s + factCost(f, pricer), 0) * init.scale;
        expect(close(stateCost(init.state, pricer), facts)).toBe(true);
      }),
      RUNS,
    );
  });
});

describe("property: combining", () => {
  it("cards add up to start − final in both scenarios; 0 ≤ savings ≤ start; totals low ≤ high", () => {
    fc.assert(
      fc.property(datasetArb, (d) => {
        const { combos } = analyze(d);
        for (const c of combos) {
          for (const sc of ["low", "high"] as const) {
            const cards = [...c.savings, ...c.opportunities].reduce((s, p) => s + p[sc], 0);
            expect(close(cards, c.startUsd - c.final[sc], 1e-7)).toBe(true);
            for (const p of [...c.savings, ...c.opportunities]) {
              expect(p[sc]).toBeGreaterThanOrEqual(-1e-9);
              expect(p[sc]).toBeLessThanOrEqual(c.startUsd + 1e-9);
            }
          }
          expect(c.final.high).toBeLessThanOrEqual(c.final.low + 1e-7 * Math.max(1, c.startUsd));
          expect(c.afterSavings.high).toBeLessThanOrEqual(c.afterSavings.low + 1e-7 * Math.max(1, c.startUsd));
        }
      }),
      RUNS,
    );
  });

  it("fixes never create or destroy tokens; only a declared token factor changes cost per token", () => {
    fc.assert(
      fc.property(datasetArb, (d) => {
        const { findings, jobs } = analyze(d);
        for (const f of findings) {
          if (!f.fix) continue;
          const state = jobs.find((j) => j.id === f.job)!.slices;
          for (const sc of ["low", "high"] as const) {
            const after = f.fix(state, sc);
            expect(close(totalCount(after), totalCount(state))).toBe(true);
            const factors = new Set(after.map((s) => s.tokenFactor));
            for (const x of factors) expect([1, 1.35]).toContain(x);
          }
        }
      }),
      RUNS,
    );
  });

  it("the total doesn't depend on the order fixes are applied", () => {
    fc.assert(
      fc.property(datasetArb, fc.integer({ min: 0, max: 1_000_000 }), (d, seed) => {
        const { combos, jobs, pricer } = analyze(d);
        for (const c of combos) {
          const fixes = [...c.savings, ...c.opportunities].map((p) => p.finding);
          if (fixes.length < 2) continue;
          const start = jobs.find((j) => j.id === c.job)!.slices;
          const shuffled = [...fixes];
          let x = seed;
          for (let i = shuffled.length - 1; i > 0; i--) {
            x = (x * 1103515245 + 12345) % 2147483648;
            const k = x % (i + 1);
            [shuffled[i], shuffled[k]] = [shuffled[k]!, shuffled[i]!];
          }
          const a = applyInOrder(start, fixes, pricer);
          const b = applyInOrder(start, shuffled, pricer);
          for (const sc of ["low", "high"] as const) {
            expect(close(stateCost(a.end[sc], pricer), stateCost(b.end[sc], pricer), 1e-7)).toBe(true);
          }
        }
      }),
      RUNS,
    );
  });
});

describe("property: the report", () => {
  it("the same input gives the same report, whatever the order of the facts", () => {
    fc.assert(
      fc.property(datasetArb, (d) => {
        const a = audit(d);
        const reversed = { ...d, usage: [...d.usage].reverse() };
        expect(audit(reversed)).toEqual(a);
        expect(audit(d)).toEqual(a);
      }),
      { numRuns: 200 },
    );
  });

  it("cards are multiples of $10, low ≤ high, and add up to the answer exactly", () => {
    fc.assert(
      fc.property(datasetArb, (d) => {
        const r = audit(d);
        for (const c of [...r.savings, ...r.opportunities]) {
          expect(c.lowUsd % 10).toBe(0);
          expect(c.highUsd % 10).toBe(0);
          expect(c.lowUsd).toBeLessThanOrEqual(c.highUsd);
        }
        expect(r.savings.reduce((s, c) => s + c.lowUsd, 0)).toBe(r.answer.savingsUsd);
        expect(r.opportunities.reduce((s, c) => s + c.lowUsd, 0)).toBe(r.answer.opportunitiesLowUsd);
        expect(r.opportunities.reduce((s, c) => s + c.highUsd, 0)).toBe(r.answer.opportunitiesHighUsd);
        expect(r.answer.savingsUsd).toBe(roundTo(r.savings.reduce((s, c) => s + c.rawLowUsd, 0)));
        // Nothing that changes behavior counts toward the headline.
        for (const c of r.savings) expect(["batch", "caching"]).toContain(c.checkId);
      }),
      { numRuns: 100 },
    );
  });

  it("largest-remainder rounding always sums to the rounded total", () => {
    fc.assert(
      fc.property(fc.array(fc.double({ min: 0, max: 100_000, noNaN: true }), { maxLength: 30 }), (values) => {
        const rounded = largestRemainder(values);
        expect(rounded.reduce((s, v) => s + v, 0)).toBe(roundTo(values.reduce((s, v) => s + v, 0)));
        rounded.forEach((r, i) => {
          expect(r % 10).toBe(0);
          expect(Math.abs(r - values[i]!)).toBeLessThan(10 + 1e-9);
        });
      }),
    );
  });

  it("rounded ranges keep low ≤ high and add up on both ends", () => {
    const range = fc.tuple(fc.double({ min: 0, max: 50_000, noNaN: true }), fc.double({ min: 0, max: 50_000, noNaN: true })).map(([a, b]) => [Math.min(a, b), Math.max(a, b)] as [number, number]);
    fc.assert(
      fc.property(fc.array(range, { maxLength: 25 }), (ranges) => {
        const { lows, highs } = roundRanges(ranges);
        lows.forEach((l, i) => expect(l).toBeLessThanOrEqual(highs[i]!));
        expect(lows.reduce((s, v) => s + v, 0)).toBe(roundTo(ranges.reduce((s, [l]) => s + l, 0)));
        expect(highs.reduce((s, v) => s + v, 0)).toBe(roundTo(ranges.reduce((s, [, h]) => s + h, 0)));
      }),
    );
  });
});

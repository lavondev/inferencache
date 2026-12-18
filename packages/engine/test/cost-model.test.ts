// Unit tests for the cost model (section 6): building the starting state, and the fixes as
// slice transforms. Exact numbers, so mutation testing can tell right math from wrong.

import { describe, expect, it } from "vitest";
import { moveModel, moveTier, raiseCacheShare } from "../src/cost/fixes";
import { buildInitialState, factCost, jobOf, type Slice, sliceCost, stateCost, tokenTotals, totalCount } from "../src/cost/slices";
import { Pricer } from "../src/pricing/pricer";
import { defaultPrices } from "../src/pricing/table";
import { dataset, fact } from "./build";

const pricer = new Pricer(defaultPrices);

describe("buildInitialState", () => {
  const facts = [
    fact({ date: "2026-09-03", model: "claude-opus-5-5", apiKey: "etl", uncached: 1_000_000, read: 2_000_000, output: 500_000 }),
    fact({ date: "2026-09-01", model: "claude-opus-5-5", apiKey: "etl", uncached: 1_000_000, read: 2_000_000, output: 500_000 }),
    fact({ date: "2026-09-02", model: "claude-opus-5-5", apiKey: null, workspace: "Research", uncached: 1_000_000 }),
    fact({ date: "2026-09-02", model: "claude-opus-5-5", apiKey: null, workspace: null, uncached: 2_000_000 }),
    fact({ date: "2026-09-02", model: "claude-unknown-9", apiKey: "etl", uncached: 5_000_000 }),
    fact({ date: "2026-09-02", model: "claude-opus-5-5", apiKey: "etl", contextWindow: "200k-1M", uncached: 3_000_000 }),
    fact({ date: "2026-09-02", model: "claude-opus-5-5", apiKey: "etl", webSearches: 7 }),
    fact({ date: "2026-09-04", model: "claude-opus-5-5", apiKey: "etl", uncached: 0, read: 0, output: 0 }),
  ];
  const init = buildInitialState(dataset(facts), pricer);

  it("names jobs by key, then workspace, then account", () => {
    expect(jobOf(facts[0]!)).toBe("anthropic:key:etl");
    expect(jobOf(facts[2]!)).toBe("anthropic:workspace:Research");
    expect(jobOf(facts[3]!)).toBe("anthropic:account:anthropic");
  });

  it("builds one slice per price dimension, in key order, with classes in order", () => {
    expect(init.state.map((s) => s.job)).toEqual(["anthropic:account:anthropic", "anthropic:key:etl", "anthropic:workspace:Research"]);
    const etl = init.state.find((s) => s.job === "anthropic:key:etl")!;
    expect(etl.priceDate).toBe("2026-09-01");
    expect(etl.origin).toBe("claude-opus-5-5");
    expect(etl.tokenFactor).toBe(1);
    expect(etl.tokens).toEqual([
      { direction: "input", modality: "text", cache: "none", cacheTtl: null, count: 2_000_000 },
      { direction: "input", modality: "text", cache: "read", cacheTtl: null, count: 4_000_000 },
      { direction: "output", modality: "text", cache: "none", cacheTtl: null, count: 1_000_000 },
    ]);
  });

  it("the starting cost equals the sum of fact costs, scaled to 30 days", () => {
    // etl: 2 × (1M × $4 + 2M × $0.20 + 0.5M × $20) = $28.80; Research $4; account $8.
    expect(stateCost(init.state, pricer)).toBeCloseTo(28.8 + 4 + 8, 9);
    expect(sliceCost(init.state.find((s) => s.job === "anthropic:key:etl")!, pricer)).toBeCloseTo(28.8, 9);
    expect(factCost(facts[0]!, pricer)).toBeCloseTo(14.4, 9);
    const half = buildInitialState(dataset(facts, { days: 15, end: "2026-09-15" }), pricer);
    expect(half.scale).toBe(2);
    expect(stateCost(half.state, pricer)).toBeCloseTo(2 * 40.8, 9);
  });

  it("tracks unpriced tokens by model and reason, largest first, and web searches", () => {
    expect(init.unpriced).toEqual([
      { model: "claude-unknown-9", provider: "anthropic", reason: "the model isn't in the price table", tokens: 5_000_000, searches: 0 },
      { model: "claude-opus-5-5", provider: "anthropic", reason: "long-context (200K–1M) prices aren't in the price table yet", tokens: 3_000_000, searches: 0 },
      {
        model: "claude-opus-5-5",
        provider: "anthropic",
        reason: "web searches are billed per search, and that price isn't in the table yet",
        tokens: 0,
        searches: 7,
      },
    ]);
  });

  it("ties between unpriced models sort by model id", () => {
    const tie = buildInitialState(
      dataset([fact({ date: "2026-09-01", model: "claude-zz", uncached: 10 }), fact({ date: "2026-09-01", model: "claude-aa", uncached: 10 })]),
      pricer,
    );
    expect(tie.unpriced.map((u) => u.model)).toEqual(["claude-aa", "claude-zz"]);
  });

  it("records daily cost and tokens, hours, requests and input per request", () => {
    expect(init.dailyCost.get("anthropic:key:etl")!.get("2026-09-03")).toBeCloseTo(14.4, 9);
    expect(init.dailyTokens.get("anthropic:key:etl")!.get("2026-09-03")).toBe(3_500_000);
    expect(init.hourlyTokens.size).toBe(0);

    const withHours = buildInitialState(
      dataset([
        fact({ date: "2026-09-01", hour: 2, model: "gpt-5.4", uncached: 300, output: 10, requests: 3 }),
        fact({ date: "2026-09-01", hour: 14, model: "gpt-5.4", uncached: 100, read: 100, output: 0, requests: 1 }),
        fact({ date: "2026-09-02", hour: 2, model: "gpt-5.4", uncached: 50, requests: 1 }),
      ], { days: 15, end: "2026-09-15" }),
      pricer,
    );
    const job = "openai:key:job";
    expect([...withHours.hourlyTokens.get(job)!.entries()].sort()).toEqual([
      [14, 200],
      [2, 360],
    ]);
    expect(withHours.requests.get(job)!.get("gpt-5.4")).toBe(10);
    expect(withHours.dailyInputPerRequest.get(job)!.get("gpt-5.4")!.get("2026-09-01")).toEqual([500, 4]);
    expect(withHours.dailyInputPerRequest.get(job)!.get("gpt-5.4")!.get("2026-09-02")).toEqual([50, 1]);
  });

  it("an all-zero fact makes no slice", () => {
    const zero = buildInitialState(dataset([fact({ date: "2026-09-01", model: "claude-opus-5-5" })]), pricer);
    expect(zero.state).toEqual([]);
  });

  it("counts tokens by class across slices", () => {
    expect(tokenTotals(init.state).get("input:text:none:-")).toBe(2_000_000 + 1_000_000 + 2_000_000);
    expect(totalCount(init.state)).toBe(5_000_000 + 4_000_000 + 1_000_000);
  });
});

const slice = (over: Partial<Slice> = {}): Slice => ({
  job: "anthropic:key:a",
  provider: "anthropic",
  model: "claude-opus-5-5",
  origin: "claude-opus-5-5",
  serviceTier: "standard",
  contextWindow: "0-200k",
  speed: "standard",
  inferenceGeo: "global",
  priceDate: "2026-09-01",
  tokens: [
    { direction: "input", modality: "text", cache: "none", cacheTtl: null, count: 1000 },
    { direction: "output", modality: "text", cache: "none", cacheTtl: null, count: 100 },
  ],
  tokenFactor: 1,
  ...over,
});

describe("fixes", () => {
  it("moveTier moves a share of matching slices and leaves the rest", () => {
    const other = slice({ job: "anthropic:key:b" });
    const out = moveTier(pricer, [slice(), other], (s) => s.job === "anthropic:key:a", "batch", 0.75);
    expect(out).toHaveLength(3);
    expect(out[0]!.serviceTier).toBe("standard");
    expect(out[0]!.tokens.map((t) => t.count)).toEqual([250, 25]);
    expect(out[1]!.serviceTier).toBe("batch");
    expect(out[1]!.tokens.map((t) => t.count)).toEqual([750, 75]);
    expect(out[2]).toBe(other);
    // (1000 × $4 + 100 × $20) / 1M = $0.006; a quarter at full price, three quarters at half.
    expect(stateCost(out.slice(0, 2), pricer)).toBeCloseTo(0.006 * (0.25 + 0.75 * 0.5), 12);
  });

  it("moveTier with share 1 leaves no remainder; share 0 or an unpriced tier changes nothing", () => {
    expect(moveTier(pricer, [slice()], () => true, "batch", 1).map((s) => s.serviceTier)).toEqual(["batch"]);
    const s = slice();
    expect(moveTier(pricer, [s], () => true, "batch", 0)[0]).toBe(s);
    expect(moveTier(pricer, [s], () => true, "flex", 1)[0]).toBe(s);
  });

  it("moveModel records the token factor and keeps the origin", () => {
    const out = moveModel(pricer, [slice()], () => true, "claude-sonnet-5-5", 0.5, 1.35);
    expect(out).toHaveLength(2);
    expect(out[0]!.tokens.map((t) => t.count)).toEqual([500, 50]);
    expect(out[1]).toMatchObject({ model: "claude-sonnet-5-5", origin: "claude-opus-5-5", tokenFactor: 1.35 });
    expect(out[1]!.tokens.map((t) => t.count)).toEqual([500, 50]);
    // Sonnet 5.5: (500 × $2 + 50 × $10) × 1.35 / 1M.
    expect(sliceCost(out[1]!, pricer)).toBeCloseTo((1000 + 500) * 1.35 / 1e6, 12);
  });

  it("moveModel won't move to a model that can't price every class", () => {
    const s = slice({ provider: "openai", model: "gpt-5.4", origin: "gpt-5.4", contextWindow: null, speed: null, inferenceGeo: null });
    const withRead = { ...s, tokens: [...s.tokens, { direction: "input" as const, modality: "text" as const, cache: "read" as const, cacheTtl: null, count: 5 }] };
    expect(moveModel(pricer, [withRead], () => true, "gpt-5.5-pro", 1, 1)[0]).toBe(withRead);
    expect(moveModel(pricer, [s], () => true, "gpt-5.5-pro", 1, 1)[0]!.model).toBe("gpt-5.5-pro");
    expect(moveModel(pricer, [s], () => false, "gpt-5.5-pro", 1, 1)[0]).toBe(s);
  });

  it("raiseCacheShare on Anthropic moves tokens to reads and 5-minute writes", () => {
    const s = slice({ tokens: [...slice().tokens, { direction: "input", modality: "text", cache: "write", cacheTtl: "5m", count: 10 }] });
    const [out] = raiseCacheShare(pricer, [s], () => true, 0.6, 0.2);
    // Text input 1010: target reads 606, moved 606, of which 20% are writes.
    const by = Object.fromEntries(out!.tokens.map((t) => [`${t.direction}:${t.cache}`, t.count]));
    expect(by["input:none"]).toBeCloseTo(1000 - 606, 9);
    expect(by["input:read"]).toBeCloseTo(606 * 0.8, 9);
    expect(by["input:write"]).toBeCloseTo(10 + 606 * 0.2, 9);
    expect(by["output:none"]).toBe(100);
    expect(totalCount([out!])).toBeCloseTo(totalCount([s]), 9);
  });

  it("raiseCacheShare on OpenAI keeps writes at the uncached price", () => {
    const s = slice({ provider: "openai", model: "gpt-5.4", origin: "gpt-5.4", contextWindow: null, speed: null, inferenceGeo: null });
    const [out] = raiseCacheShare(pricer, [s], () => true, 0.5, 0.1);
    const by = Object.fromEntries(out!.tokens.map((t) => [`${t.direction}:${t.cache}`, t.count]));
    expect(by["input:none"]).toBeCloseTo(500 + 50, 9);
    expect(by["input:read"]).toBeCloseTo(450, 9);
    expect(by["input:write"]).toBeUndefined();
  });

  it("raiseCacheShare changes nothing when already at target, unmatched, or with no read price", () => {
    const at = slice({ tokens: [{ direction: "input", modality: "text", cache: "read", cacheTtl: null, count: 700 }, { direction: "input", modality: "text", cache: "none", cacheTtl: null, count: 300 }] });
    expect(raiseCacheShare(pricer, [at], () => true, 0.6, 0.2)[0]).toBe(at);
    const s = slice();
    expect(raiseCacheShare(pricer, [s], () => false, 0.6, 0.2)[0]).toBe(s);
    const pro = slice({ provider: "openai", model: "gpt-5.5-pro", origin: "gpt-5.5-pro", contextWindow: null, speed: null, inferenceGeo: null });
    expect(raiseCacheShare(pricer, [pro], () => true, 0.6, 0.2)[0]).toBe(pro);
  });
});

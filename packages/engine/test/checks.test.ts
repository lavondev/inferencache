// Unit tests for each check (section 7.3) and for combining (7.4), with exact numbers.

import { describe, expect, it } from "vitest";
import { analyze, audit } from "../src/audit";
import { batchCheck, shapeSignal } from "../src/checks/batch";
import { cachingCheck, inputStability } from "../src/checks/caching";
import { changesCheck } from "../src/checks/changes";
import { smallerModelExclusion, tokenizerFactors } from "../src/checks/model-common";
import { isIdLike, meaningfulWords, nameWords, shortId } from "../src/checks/names";
import { premiumCheck } from "../src/checks/premium";
import { smallerModelCheck } from "../src/checks/smaller-model";
import { successorCheck } from "../src/checks/successor";
import type { CheckContext, Finding, JobView } from "../src/checks/types";
import { combineJob, stageSort } from "../src/combine/combine";
import { moveModel } from "../src/cost/fixes";
import { stateCost } from "../src/cost/slices";
import type { Dataset } from "../src/model/types";
import { defaultPrices } from "../src/pricing/table";
import { daily, dataset, isSeptemberWeekend } from "./build";

function setup(d: Dataset, over: Partial<CheckContext> = {}) {
  const a = analyze(d);
  const ctx: CheckContext = {
    pricer: a.pricer,
    capabilities: a.caps,
    answers: {},
    periodStart: d.coverage.periodStart!,
    periodEnd: d.coverage.periodEnd!,
    periodDays: d.coverage.periodDays,
    flaggedModels: new Set(),
    ...over,
  };
  const job = (label: string): JobView => a.jobs.find((j) => j.label === label)!;
  return { a, ctx, job };
}

const fixSaves = (f: Finding, job: JobView, ctx: CheckContext, scenario: "low" | "high") =>
  stateCost(job.slices, ctx.pricer) - stateCost(f.fix!(job.slices, scenario), ctx.pricer);

/** An Anthropic job on Opus 5.5: 1M input and 0.1M output a weekday ($6), `weekend` × that at weekends. */
const opusJob = (key: string, weekend = 1, opts: { skip?: (i: number) => boolean; tier?: "standard" | "batch" } = {}) =>
  daily(30, (date, i) => {
    if (opts.skip?.(i)) return [];
    const s = isSeptemberWeekend(i) ? weekend : 1;
    return { date, model: "claude-opus-5-5", apiKey: key, serviceTier: opts.tier ?? "standard", uncached: 1_000_000 * s, output: 100_000 * s };
  });

describe("names", () => {
  it("splits names into words", () => {
    expect(nameWords("HTTPServerJob")).toEqual(["http", "server", "job"]);
    expect(nameWords("nightly2Sync")).toEqual(["nightly", "2", "sync"]);
    expect(nameWords("ETL_daily  report")).toEqual(["etl", "daily", "report"]);
    expect(meaningfulWords("Default project 2")).toEqual([]);
    expect(meaningfulWords("prod-nightly-etl")).toEqual(["nightly", "etl"]);
  });

  it("tells ids from names and shortens ids", () => {
    expect(isIdLike("apikey_01AbCd")).toBe(true);
    expect(isIdLike("key_anon0001")).toBe(true);
    expect(isIdLike("sk-ant-xyz")).toBe(true);
    expect(isIdLike("proj_abc")).toBe(true);
    expect(isIdLike("nightly-etl")).toBe(false);
    expect(shortId("apikey_01AbCdEfGhIjKl")).toBe("apikey_…IjKl");
    expect(shortId("sk-ant-api03-abcdefgh")).toBe("sk-a…efgh");
    expect(shortId("key_anon0001")).toBe("key_anon0001");
    expect(shortId("a-very-long-human-name")).toBe("a-very-long-human-name");
  });
});

describe("batch: shape signal", () => {
  it("measures weekend volume against weekdays and the share of active days", () => {
    const { ctx, job } = setup(dataset(opusJob("nightly-etl", 0.8)));
    expect(shapeSignal(job("nightly-etl"), ctx)).toEqual({ agrees: true, weekendRatio: expect.closeTo(0.8, 9), activeDayShare: 1, nightShare: null });
  });

  it("weekend volume under 70% doesn't agree", () => {
    const { ctx, job } = setup(dataset(opusJob("nightly-etl", 0.5)));
    expect(shapeSignal(job("nightly-etl"), ctx).agrees).toBe(false);
  });

  it("a job active on under 75% of days doesn't agree", () => {
    const { ctx, job } = setup(dataset(opusJob("nightly-etl", 1, { skip: (i) => i % 4 === 0 && !isSeptemberWeekend(i) })));
    const s = shapeSignal(job("nightly-etl"), ctx);
    expect(s.activeDayShare).toBeCloseTo(24 / 30, 9);
    expect(s.agrees).toBe(true);
    const sparse = setup(dataset(opusJob("nightly-etl", 1, { skip: (i) => i % 2 === 0 })));
    expect(shapeSignal(sparse.job("nightly-etl"), sparse.ctx)).toMatchObject({ activeDayShare: 0.5, agrees: false });
  });

  it("with hourly data, half the tokens between midnight and 6 a.m. UTC agrees", () => {
    const facts = daily(30, (date, i) => [
      { date, hour: 2, model: "claude-opus-5-5", apiKey: "svc", uncached: isSeptemberWeekend(i) ? 0 : 600_000 },
      { date, hour: 14, model: "claude-opus-5-5", apiKey: "svc", uncached: isSeptemberWeekend(i) ? 0 : 400_000 },
    ]);
    const { ctx, job } = setup(dataset(facts, { caps: ["hasTokenUsage", "hasServiceTier", "hasKeyNames", "hasHourly"] }));
    expect(shapeSignal(job("svc"), ctx)).toMatchObject({ nightShare: 0.6, weekendRatio: 0, agrees: true });
  });
});

describe("batch: outcomes", () => {
  const outcome = (key: string, weekend = 1, answers: Record<string, "yes" | "no" | "not-sure"> = {}) => {
    const { ctx, job } = setup(dataset(opusJob(key, weekend)), { answers });
    return batchCheck.run(job(key), ctx);
  };

  it("background name and steady shape: savings, Likely, with evidence", () => {
    const [f] = outcome("nightly-etl");
    expect(f).toMatchObject({ id: "batch:anthropic:key:nightly-etl", kind: "savings", stage: "pricing-option", confidence: "Likely", risk: "Low risk" });
    expect(f!.evidence).toEqual([
      { metric: "name", value: "nightly-etl" },
      { metric: "backgroundWords", value: "nightly, etl" },
      { metric: "interactiveWords", value: "" },
      { metric: "weekendRatio", value: 1 },
      { metric: "activeDayShare", value: 1 },
      { metric: "nightShare", value: null },
      { metric: "batchTokenShare", value: 0 },
      { metric: "answeredYes", value: false },
    ]);
    expect(f!.assumptions).toEqual(["BATCH_ELIGIBLE_SHARE", "BACKGROUND_WORDS", "INTERACTIVE_WORDS", "WEEKEND_STEADY_RATIO", "ACTIVE_DAY_SHARE"]);
  });

  it("the fix moves 75% (cautious) or all (hopeful) of the standard tier to batch", () => {
    const { ctx, job } = setup(dataset(opusJob("nightly-etl")));
    const [f] = batchCheck.run(job("nightly-etl"), ctx);
    // $6 a day × 30 = $180 a month; batch halves the share moved.
    expect(fixSaves(f!, job("nightly-etl"), ctx, "low")).toBeCloseTo(67.5, 9);
    expect(fixSaves(f!, job("nightly-etl"), ctx, "high")).toBeCloseTo(90, 9);
  });

  it("background name without shape, mixed words, or a neutral steady name: a question", () => {
    expect(outcome("nightly-etl", 0.5)[0]!.kind).toBe("question");
    expect(outcome("etl-api")[0]!.kind).toBe("question");
    expect(outcome("service-a")[0]!.kind).toBe("question");
  });

  it("interactive-only names, or neutral names without shape: nothing", () => {
    expect(outcome("support-chat")).toEqual([]);
    expect(outcome("service-a", 0.5)).toEqual([]);
  });

  it("answers decide: yes is savings even for a live name, no removes it", () => {
    expect(outcome("support-chat", 1, { "batch:anthropic:key:support-chat": "yes" })[0]).toMatchObject({ kind: "savings" });
    expect(outcome("nightly-etl", 1, { "batch:anthropic:key:nightly-etl": "no" })).toEqual([]);
    expect(outcome("nightly-etl", 0.5, { "batch:anthropic:key:nightly-etl": "not-sure" })[0]!.kind).toBe("question");
  });

  it("a job already all on batch has nothing to move; a flagged model caps it at Estimate", () => {
    const allBatch = setup(dataset(opusJob("nightly-etl", 1, { tier: "batch" })));
    expect(batchCheck.run(allBatch.job("nightly-etl"), allBatch.ctx)).toEqual([]);
    const flagged = setup(dataset(opusJob("nightly-etl")), { flaggedModels: new Set(["claude-opus-5-5"]) });
    expect(batchCheck.run(flagged.job("nightly-etl"), flagged.ctx)[0]!.confidence).toBe("Estimate");
  });

  it("counts only the slices still on standard", () => {
    const facts = [...opusJob("nightly-etl"), ...opusJob("nightly-etl", 1, { tier: "batch" }).map((f) => ({ ...f, tokens: f.tokens.map((t) => ({ ...t, count: t.count * 3 })) }))];
    const { ctx, job } = setup(dataset(facts));
    const [f] = batchCheck.run(job("nightly-etl"), ctx);
    expect(f!.evidence.find((e) => e.metric === "batchTokenShare")!.value).toBeCloseTo(0.75, 9);
    expect(fixSaves(f!, job("nightly-etl"), ctx, "high")).toBeCloseTo(90, 9);
  });
});

/** OpenAI gpt-5.4: 10M uncached input and 0.1M output a day over `requests(i)` requests. */
const gptJob = (key: string, requests: (i: number) => number, read = 0, model = "gpt-5.4") =>
  daily(30, (date, i) => ({ date, model, apiKey: key, uncached: 10_000_000 - read, read, output: 100_000, requests: requests(i) }));

describe("caching", () => {
  it("with request counts and a stable input size: savings, with writes from request counts", () => {
    const { ctx, job } = setup(dataset(gptJob("svc", () => 1000)));
    const [f] = cachingCheck.run(job("svc"), ctx);
    expect(f).toMatchObject({ id: "caching:openai:key:svc:gpt-5.4", kind: "savings", stage: "caching", confidence: "Likely", model: "gpt-5.4" });
    expect(f!.evidence).toEqual([
      { metric: "cacheReadShare", value: 0 },
      { metric: "avgInputPerRequest", value: 10_000 },
      { metric: "minCacheable", value: 1024 },
      { metric: "inputSizeVariation", value: 0 },
      { metric: "hasRequestCounts", value: true },
    ]);
    expect(f!.assumptions).toEqual(["CACHE_TARGET_SHARE", "CACHE_WRITES_PER_DAY", "CACHE_MIN_INPUT_MULTIPLE", "INPUT_STABILITY_MAX_CV"]);
    // 300M input a month. Cautious: 35% cached, 288 of 1,000 daily requests write. Hopeful: 60%, 24.
    expect(fixSaves(f!, job("svc"), ctx, "low")).toBeCloseTo(105 * (1 - 0.288) * 2.25, 6);
    expect(fixSaves(f!, job("svc"), ctx, "high")).toBeCloseTo(180 * (1 - 0.024) * 2.25, 6);
  });

  it("an unstable input size makes it an opportunity rated Estimate", () => {
    const { ctx, job } = setup(dataset(gptJob("svc", (i) => (i % 2 === 0 ? 500 : 1500))));
    expect(cachingCheck.run(job("svc"), ctx)[0]).toMatchObject({ kind: "opportunity", confidence: "Estimate" });
  });

  it("without request counts: an opportunity, with writes from the fallback share", () => {
    const { ctx, job } = setup(dataset(opusJob("svc")));
    const [f] = cachingCheck.run(job("svc"), ctx);
    expect(f).toMatchObject({ kind: "opportunity", confidence: "Estimate" });
    expect(f!.assumptions).toEqual(["CACHE_TARGET_SHARE", "CACHE_WRITE_SHARE_NO_REQUESTS"]);
    expect(f!.evidence.find((e) => e.metric === "hasRequestCounts")!.value).toBe(false);
    // 30M input. Cautious: 10.5M cached, a fifth of it written at $5 and the rest read at $0.20.
    const low = 10.5 * 4 - (10.5 * 0.2 * 5 + 10.5 * 0.8 * 0.2);
    expect(fixSaves(f!, job("svc"), ctx, "low")).toBeCloseTo(low, 6);
  });

  it("is skipped when the job already reads enough, prompts are too short, or there's no read price", () => {
    const already = setup(dataset(gptJob("svc", () => 1000, 4_000_000)));
    expect(cachingCheck.run(already.job("svc"), already.ctx)).toEqual([]);
    const short = setup(dataset(gptJob("svc", () => 7000)));
    expect(cachingCheck.run(short.job("svc"), short.ctx)).toEqual([]);
    const pro = setup(dataset(gptJob("svc", () => 1000, 0, "gpt-5.5-pro")));
    expect(cachingCheck.run(pro.job("svc"), pro.ctx)).toEqual([]);
  });

  it("input stability is the coefficient of variation over at least 3 days", () => {
    expect(inputStability(undefined)).toBeNull();
    expect(inputStability(new Map([["a", [10, 1]], ["b", [10, 1]]]))).toBeNull();
    expect(inputStability(new Map<string, [number, number]>([["a", [10, 1]], ["b", [20, 1]], ["c", [30, 1]]]))).toBeCloseTo(Math.sqrt(200 / 3) / 20, 12);
    expect(inputStability(new Map<string, [number, number]>([["a", [0, 1]], ["b", [0, 1]], ["c", [0, 1]]]))).toBeNull();
    expect(inputStability(new Map<string, [number, number]>([["a", [10, 0]], ["b", [10, 1]], ["c", [10, 1]], ["d", [10, 1]]]))).toBe(0);
  });
});

describe("model checks", () => {
  it("tokenizer factors: legacy Claude to current is 1.35 in the cautious case", () => {
    const m = (id: string) => defaultPrices.model(id)!;
    expect(tokenizerFactors(m("claude-sonnet-4-6"), m("claude-sonnet-5-5"))).toEqual([1.35, 1]);
    expect(tokenizerFactors(m("claude-opus-4-8"), m("claude-opus-5-5"))).toEqual([1, 1]);
    expect(tokenizerFactors(m("gpt-5.4"), m("gpt-5.4-mini"))).toEqual([1, 1]);
  });

  it("the smaller-model check fires on short, read-heavy, write-little work, as an opportunity", () => {
    const { ctx, job } = setup(dataset(gptJob("tagger", () => 1000)));
    expect(smallerModelExclusion(job("tagger"), "gpt-5.4")).toBeNull();
    const [f] = smallerModelCheck.run(job("tagger"), ctx);
    expect(f).toMatchObject({ kind: "opportunity", stage: "model", target: "gpt-5.4-mini", risk: "Test first", confidence: "Sure" });
    expect(f!.evidence).toEqual([
      { metric: "outputPerInput", value: 0.01 },
      { metric: "avgInputPerRequest", value: 10_000 },
      { metric: "tokenizerFactor", value: 1 },
    ]);
    // 300M in, 3M out a month: gpt-5.4 $750 + $45; gpt-5.4-mini $225 + $13.50. Half moves, then 90%.
    const diff = 795 - 238.5;
    expect(fixSaves(f!, job("tagger"), ctx, "low")).toBeCloseTo(0.5 * diff, 6);
    expect(fixSaves(f!, job("tagger"), ctx, "high")).toBeCloseTo(0.9 * diff, 6);
  });

  it("the smaller-model check gives its reason for not firing", () => {
    const cached = setup(dataset(gptJob("agent", () => 1000, 6_000_000)));
    expect(smallerModelExclusion(cached.job("agent"), "gpt-5.4")).toMatch(/cache reads are half or more/);
    const long = setup(dataset(gptJob("docs", () => 100)));
    expect(smallerModelExclusion(long.job("docs"), "gpt-5.4")).toMatch(/above 20K tokens/);
    const noReq = setup(dataset(opusJob("svc")));
    expect(smallerModelExclusion(noReq.job("svc"), "claude-opus-5-5")).toMatch(/request counts are missing/);
    const chatty = setup(dataset(daily(30, (date) => ({ date, model: "gpt-5.4", apiKey: "chat", uncached: 1_000_000, output: 100_000, requests: 100 }))));
    expect(smallerModelExclusion(chatty.job("chat"), "gpt-5.4")).toMatch(/output isn't small/);
    expect(smallerModelExclusion(chatty.job("chat"), "gpt-4o")).toBe("no input");
  });

  it("successor: a newer model in the family, rated by tokenizer change", () => {
    const facts = daily(30, (date) => [
      { date, model: "claude-sonnet-4-6", apiKey: "svc", uncached: 1_000_000 },
      { date, model: "claude-opus-4-8", apiKey: "svc", uncached: 1_000_000 },
    ]);
    const { ctx, job } = setup(dataset(facts));
    const found = successorCheck.run(job("svc"), ctx);
    expect(found.map((f) => [f.model, f.target, f.confidence])).toEqual([
      ["claude-opus-4-8", "claude-opus-5-5", "Sure"],
      ["claude-sonnet-4-6", "claude-sonnet-5-5", "Likely"],
    ]);
    expect(found[1]!.assumptions).toEqual(["TOKENIZER_FACTOR"]);
    // Opus 4.8 → 5.5: 30M input at $5 vs $4.
    expect(fixSaves(found[0]!, job("svc"), ctx, "low")).toBeCloseTo(30, 9);
    // Sonnet 4.6 → 5.5: $3 vs $2, cautious case with 35% more tokens.
    expect(fixSaves(found[1]!, job("svc"), ctx, "low")).toBeCloseTo(30 * (3 - 2 * 1.35), 9);
    expect(fixSaves(found[1]!, job("svc"), ctx, "high")).toBeCloseTo(30, 9);
  });

  it("when both a smaller and a newer model fit, only the smaller one is kept", () => {
    const facts = daily(30, (date) => ({ date, model: "claude-sonnet-4-6", apiKey: "tagger", uncached: 10_000_000, output: 100_000, requests: 1000 }));
    const { findings } = analyze(dataset(facts));
    expect(findings.filter((f) => f.stage === "model").map((f) => f.checkId)).toEqual(["smaller-model"]);
  });
});

describe("premium options", () => {
  const prem = (key: string, over: Record<string, unknown>, answers = {}) => {
    const facts = daily(30, (date) => ({ date, model: "claude-opus-5-5", apiKey: key, uncached: 1_000_000, ...over }));
    const { ctx, job } = setup(dataset(facts, { caps: ["hasTokenUsage", "hasServiceTier", "hasContextWindow", "hasSpeed", "hasKeyNames"] }), { answers });
    return premiumCheck.run(job(key), ctx);
  };

  it("priority, fast mode or long context on background work is a question with no dollars", () => {
    const [p] = prem("nightly-etl", { serviceTier: "priority" });
    expect(p).toMatchObject({ id: "premium:anthropic:key:nightly-etl", kind: "question", fix: null });
    expect(p!.evidence).toEqual([
      { metric: "priorityTokens", value: 30_000_000 },
      { metric: "fastTokens", value: 0 },
      { metric: "longContextTokens", value: 0 },
      { metric: "backgroundWords", value: "nightly, etl" },
    ]);
    expect(prem("nightly-etl", { speed: "fast" })[0]!.evidence[1]).toEqual({ metric: "fastTokens", value: 30_000_000 });
    expect(prem("nightly-etl", { contextWindow: "200k-1M" })[0]!.evidence[2]).toEqual({ metric: "longContextTokens", value: 30_000_000 });
    expect(prem("service-a", { serviceTier: "priority_on_demand" })).toHaveLength(1);
  });

  it("nothing for live jobs, standard options, or a 'no' answer", () => {
    expect(prem("support-chat", { serviceTier: "priority" }).length).toBe(1); // steady every day, so shape agrees
    expect(prem("nightly-etl", {})).toEqual([]);
    expect(prem("nightly-etl", { serviceTier: "priority" }, { "premium:anthropic:key:nightly-etl": "no" })).toEqual([]);
  });
});

describe("changes", () => {
  const job = (before: number, after: number, days = 30) =>
    daily(days, (date, i) => ({ date, model: "claude-opus-5-5", apiKey: "svc", uncached: (i >= days - 7 ? after : before) * 1_000_000 }));
  const run = (facts: ReturnType<typeof job>, days = 30) => {
    const { ctx, job: j } = setup(dataset(facts, { days, end: `2026-09-${String(days).padStart(2, "0")}` }));
    return changesCheck.run(j("svc"), ctx);
  };

  it("a last week at 1.8× or more, adding $100 a month, is a rising change", () => {
    const [c] = run(job(1, 2));
    expect(c).toMatchObject({ id: "changes:rising:anthropic:key:svc", kind: "change", changeUsd: 120 });
    expect(c!.evidence).toEqual([
      { metric: "change", value: "rising" },
      { metric: "ratio", value: 2 },
      { metric: "extraMonthlyUsd", value: 120 },
    ]);
  });

  it("a key that only started last week, at $100 a month or more, is new", () => {
    const [c] = run(job(0, 1));
    expect(c).toMatchObject({ id: "changes:new:anthropic:key:svc", changeUsd: 120 });
    expect(c!.evidence).toEqual([
      { metric: "change", value: "new" },
      { metric: "runRateMonthlyUsd", value: 120 },
    ]);
  });

  it("nothing under the thresholds or under 21 days", () => {
    expect(run(job(1, 1.7))).toEqual([]);
    expect(run(job(0.25, 0.5))).toEqual([]);
    expect(run(job(0, 0.5))).toEqual([]);
    expect(run(job(1, 3, 20), 20)).toEqual([]);
    expect(run(job(1, 3, 21), 21)).toHaveLength(1);
    const report = audit(dataset(job(1, 3, 20), { days: 20, end: "2026-09-20" }));
    expect(report.couldntCheck.map((c) => c.checkId)).toContain("changes");
  });
});

describe("combining (7.4)", () => {
  const facts = daily(30, (date) => ({ date, model: "claude-opus-4-8", apiKey: "nightly-etl", uncached: 1_000_000, output: 100_000 }));

  it("sorts by stage, then id", () => {
    const f = (id: string, stage: Finding["stage"]) => ({ id, stage }) as Finding;
    expect(stageSort([f("b", "model"), f("z", "caching"), f("a", "model"), f("y", "pricing-option")]).map((x) => x.id)).toEqual(["y", "z", "a", "b"]);
  });

  it("prices savings first, then opportunities on what the savings leave", () => {
    const { combos } = analyze(dataset(facts));
    const c = combos[0]!;
    // Opus 4.8: 30M × $5 + 3M × $25 = $225 a month.
    expect(c.startUsd).toBeCloseTo(225, 9);
    expect(c.savings.map((s) => s.finding.checkId)).toEqual(["batch"]);
    expect(c.savings[0]!.low).toBeCloseTo(225 * 0.75 * 0.5, 9);
    expect(c.savings[0]!.high).toBeCloseTo(112.5, 9);
    expect(c.afterSavings.low).toBeCloseTo(225 - 84.375, 9);
    expect(c.afterSavings.high).toBeCloseTo(112.5, 9);
    const succ = c.opportunities.find((o) => o.finding.checkId === "successor")!;
    expect(succ.pricedAfter).toBe(c.opportunities[0]!.finding.id === succ.finding.id ? "batch:anthropic:key:nightly-etl" : c.opportunities[0]!.finding.id);
    for (const sc of ["low", "high"] as const) {
      const sum = [...c.savings, ...c.opportunities].reduce((s, p) => s + p[sc], 0);
      expect(sum).toBeCloseTo(c.startUsd - c.final[sc], 9);
    }
  });

  it("drops fixes that raise cost or are worth under $10, and prices again", () => {
    const { jobs, pricer } = analyze(dataset(facts));
    const j = jobs[0]!;
    const pricier: Finding = {
      id: "test:pricier",
      checkId: "test",
      kind: "opportunity",
      stage: "model",
      job: j.id,
      model: null,
      fix: (state) => moveModel(pricer, state, () => true, "claude-opus-4-1", 1, 1),
      evidence: [],
      assumptions: [],
      confidence: "Sure",
      risk: "Test first",
    };
    const tiny: Finding = { ...pricier, id: "test:tiny", fix: (state) => moveModel(pricer, state, () => true, "claude-opus-5-5", 0.001, 1) };
    const c = combineJob(j.id, j.slices, [pricier, tiny], pricer);
    expect(c.opportunities).toEqual([]);
    expect(c.dropped.map((d) => [d.finding.id, d.reason]).sort()).toEqual([
      ["test:pricier", "increases-cost"],
      ["test:tiny", "below-minimum"],
    ]);
    expect(c.final.low).toBeCloseTo(c.startUsd, 9);
  });

  it("questions are priced on the state after savings and never counted", () => {
    const { jobs, pricer } = analyze(dataset(facts));
    const j = jobs[0]!;
    const q: Finding = {
      id: "q",
      checkId: "batch",
      kind: "question",
      stage: "pricing-option",
      job: j.id,
      model: null,
      fix: (state) => moveModel(pricer, state, () => true, "claude-opus-5-5", 1, 1),
      evidence: [],
      assumptions: [],
      confidence: "Estimate",
      risk: "Low risk",
    };
    const c = combineJob(j.id, j.slices, [q, { ...q, id: "q0", fix: null }], pricer);
    expect(c.questions[0]!.low).toBeCloseTo(225 - (30 * 4 + 3 * 20), 9);
    expect(c.questionsWithoutDollars.map((x) => x.id)).toEqual(["q0"]);
    expect(c.final.low).toBeCloseTo(c.startUsd, 9);
  });
});

// Layer 2: reconciliation. Real golden files must reconcile within ±2% or document why not
// (they reconcile exactly; see golden.test.ts). The synthetic cases here cover what no real file
// shows yet: discounts, workspace filters, Priority Tier, non-token costs and uneven gaps.
// Anthropic cases are synthetic, built in the real header layout with values from the API
// reference.

import { describe, expect, it } from "vitest";
import { audit } from "../src";
import { defaultPrices } from "../src/pricing/table";
import { reconcile, withinTolerance } from "../src/pricing/reconcile";
import { ANTHROPIC_COST_HEADER, REAL_FILES, anthropicUsageCsv, datasetOf, real, septemberDays, text } from "./helpers";

describe("tolerance: 0.5% or $0.01 a day, whichever is larger", () => {
  it("uses $0.01 on small days and 0.5% on large ones", () => {
    expect(withinTolerance(1.0, 1.0099)).toBe(true);
    expect(withinTolerance(1.0, 1.0101)).toBe(false);
    expect(withinTolerance(1000, 1004.9)).toBe(true);
    expect(withinTolerance(1000, 1005.1)).toBe(false);
  });
});

describe("real OpenAI golden files reconcile within ±2%", () => {
  it("activity + ungrouped cost", () => {
    const d = datasetOf([real(REAL_FILES.openaiActivity), real(REAL_FILES.openaiCost)]);
    const r = reconcile(d, defaultPrices);
    const list = r.days.reduce((s, x) => s + x.listUsd, 0);
    expect(Math.abs(list - r.billedTotalUsd) / r.billedTotalUsd).toBeLessThan(0.02);
    expect(r.status).toBe("match");
  });
});

/** Anthropic usage at Opus 5.5 list price, and a cost file billing `factor` × list on each line. */
function anthropicPair(factor: (day: number) => number, opts: { tier?: string; extraCost?: string[] } = {}) {
  const days = septemberDays(10);
  const usage = anthropicUsageCsv(
    days.flatMap((date) => [
      { date, model: "claude-opus-5-5", key: "nightly-etl", tier: opts.tier ?? "standard", uncached: 1_000_000, output: 100_000 },
      { date, model: "claude-opus-5-5", key: "support-chat", tier: opts.tier ?? "standard", uncached: 1_000_000, output: 100_000 },
    ]),
  );
  // Two keys × (1M × $4 + 0.1M × $20) = $12 a day at list, billed per token type.
  const cost = [
    ANTHROPIC_COST_HEADER,
    ...days.flatMap((date, i) => [
      `${date},claude-opus-5-5,${opts.tier ?? "standard"},0-200k,uncached_input_tokens,${(8 * factor(i)).toFixed(6)},tokens,global,standard`,
      `${date},claude-opus-5-5,${opts.tier ?? "standard"},0-200k,output_tokens,${(4 * factor(i)).toFixed(6)},tokens,global,standard`,
    ]),
    ...(opts.extraCost ?? []),
  ].join("\n");
  return datasetOf([
    text("claude_api_tokens_2026_09_01_to_2026_09_10.csv", usage),
    text("claude_api_cost_2026_09_01_to_2026_09_10.csv", cost + "\n"),
  ]);
}

describe("Anthropic: usage file joined with the cost file (synthetic, real headers)", () => {
  it("matches when billed equals list, and derives billed rates per token type", () => {
    const d = anthropicPair(() => 1);
    const r = reconcile(d, defaultPrices);
    expect(r.status).toBe("match");
    const rates = Object.fromEntries(r.billedRateChecks.map((c) => [c.tokenClass, c.billedPerMTok]));
    expect(rates.input).toBeCloseTo(4, 9);
    expect(rates.output).toBeCloseTo(20, 9);
    expect(r.billedRateChecks.every((c) => c.equalsList)).toBe(true);
  });

  it("a steady fraction warns that the file may be filtered to one workspace, and isn't a discount", () => {
    const d = anthropicPair(() => 0.5);
    const r = reconcile(d, defaultPrices);
    expect(r.status).toBe("steady-ratio");
    expect(r.ratio).toBeCloseTo(0.5, 9);
    expect(r.workspaceFilterWarning).toBe(true);
    const report = audit(d);
    expect(report.alerts.some((a) => a.kind === "workspace-filter")).toBe(true);
    expect(report.coverage.reconciliation.text).toMatch(/may be filtered to one workspace/);
  });

  it("an uneven gap flags the models and caps their findings at Estimate", () => {
    const d = anthropicPair((i) => (i % 2 === 0 ? 1 : 1.3));
    const r = reconcile(d, defaultPrices);
    expect(r.status).toBe("uneven");
    expect(r.flaggedModels).toEqual(["claude-opus-5-5"]);
    const report = audit(d);
    for (const c of [...report.savings, ...report.opportunities]) expect(c.confidence).toBe("Estimate");
  });

  it("Priority Tier usage is left out of reconciliation", () => {
    const days = septemberDays(10);
    const usage = anthropicUsageCsv(
      days.flatMap((date) => [
        { date, model: "claude-opus-5-5", key: "a", uncached: 1_000_000 },
        { date, model: "claude-opus-5-5", key: "a", tier: "priority", uncached: 5_000_000 },
      ]),
    );
    const cost = [ANTHROPIC_COST_HEADER, ...days.map((d) => `${d},claude-opus-5-5,standard,0-200k,uncached_input_tokens,4.000000,tokens,global,standard`)].join("\n");
    const d = datasetOf([text("u.csv", usage), text("c.csv", cost + "\n")]);
    const r = reconcile(d, defaultPrices);
    expect(r.status).toBe("match");
    expect(r.priorityExcludedTokens).toBe(50_000_000);
  });

  it("code execution and web search are their own line, never spread over tokens", () => {
    const d = anthropicPair(() => 1, {
      extraCost: [
        "2026-09-01,,standard,,,25.000000,code_execution,,",
        "2026-09-02,claude-opus-5-5,standard,0-200k,,1.500000,web_search,global,standard",
      ],
    });
    const r = reconcile(d, defaultPrices);
    expect(r.status).toBe("match");
    expect(r.nonTokenCosts).toEqual(
      expect.arrayContaining([
        { costType: "code_execution", amountUsd: 25 },
        { costType: "web_search", amountUsd: 1.5 },
      ]),
    );
  });

  it("values off the documented lists leave the row unpriced and reported", () => {
    const usage = anthropicUsageCsv(septemberDays(5).map((date) => ({ date, model: "claude-opus-5-5", key: "a", tier: "turbo", uncached: 1_000_000 })));
    const report = audit(datasetOf([text("u.csv", usage)]));
    expect(report.spend.monthlyUsd).toBe(0);
    expect(report.coverage.unpriced[0]!.reason).toMatch(/usage_type=turbo/);
    expect(report.alerts.some((a) => a.kind === "unpriced")).toBe(true);
  });

  it("long context, fast mode and US-only geo are unpriced, never charged at standard rates", () => {
    const usage = anthropicUsageCsv([
      { date: "2026-09-01", model: "claude-opus-5-5", key: "a", cw: "200k-1M", uncached: 1_000_000 },
      { date: "2026-09-02", model: "claude-opus-5-5", key: "a", speed: "fast", uncached: 1_000_000 },
      { date: "2026-09-03", model: "claude-opus-5-5", key: "a", geo: "us", uncached: 1_000_000 },
      { date: "2026-09-04", model: "claude-opus-5-5", key: "a", uncached: 1_000_000 },
    ]);
    const report = audit(datasetOf([text("u.csv", usage)]));
    expect(report.coverage.unpriced.map((u) => u.reason).sort()).toEqual([
      "US-only inference prices aren't in the price table yet",
      "fast-mode prices aren't in the price table yet",
      "long-context (200K–1M) prices aren't in the price table yet",
    ]);
    // Only the one standard day is priced: $4, over a 4-day period, scaled to 30 days.
    expect(report.spend.monthlyUsd).toBeCloseTo((4 * 30) / 4, 9);
  });
});

describe("OpenAI: a steady discount scales every saving", () => {
  it("measures the ratio, reports it, and prices list-price what-ifs at it", () => {
    const header =
      "start_time,end_time,start_time_iso,end_time_iso,project_id,num_model_requests,user_id,api_key_id,model,batch,service_tier,input_tokens,output_tokens,input_cached_tokens,input_cache_write_tokens,input_cache_write_30m_tokens,input_cache_write_12h_tokens,input_uncached_tokens,input_text_tokens,output_text_tokens,input_cached_text_tokens,input_audio_tokens,input_cached_audio_tokens,output_audio_tokens,input_image_tokens,input_cached_image_tokens,output_image_tokens,api_source";
    const costHeader =
      "start_time,end_time,start_time_iso,end_time_iso,amount_value,amount_currency,quantity,quantity_unit,line_item,user_id,api_key_id,project_id,organization_id,project_name,organization_name,user_email,api_source";
    const start = Date.UTC(2026, 8, 1) / 1000;
    const usage = [header];
    const cost = [costHeader];
    for (let i = 0; i < 30; i++) {
      const t = start + i * 86400;
      // gpt-5.4: 10M uncached input at $2.50 and 1M output at $15 = $40 a day at list.
      usage.push(`${t},${t + 86400},,,proj_x,1000,,key_x,gpt-5.4,False,default,10000000,1000000,0,0,0,0,10000000,10000000,1000000,0,0,0,0,0,0,0,unlabeled`);
      cost.push(`${t},${t + 86400},,,${(40 * 0.8).toFixed(6)},usd,,,,,,,org-x,,Org,,`);
    }
    const d = datasetOf([text("usage.csv", usage.join("\n") + "\n"), text("cost.csv", cost.join("\n") + "\n")]);
    const r = reconcile(d, defaultPrices);
    expect(r.status).toBe("steady-ratio");
    expect(r.ratio).toBeCloseTo(0.8, 9);
    const report = audit(d);
    expect(report.coverage.reconciliation.text).toMatch(/steady 80% of list price/);
    // The starting state is scaled to the bill: $40 × 0.8 × 30.
    expect(report.spend.monthlyUsd).toBeCloseTo(960, 6);
  });
});

describe("an unpriced model every day doesn't switch reconciliation off (synthetic, real headers)", () => {
  /** Opus 5.5 at list ($6 a day) plus a model the table doesn't know, used and billed every day. */
  function withUnknownModel(opts: { billUnknownAs?: string } = {}) {
    const days = septemberDays(10);
    const usage = anthropicUsageCsv(
      days.flatMap((date) => [
        { date, model: "claude-opus-5-5", key: "support-chat", uncached: 1_000_000, output: 100_000 },
        { date, model: "claude-unknown-9", key: "embedder", uncached: 5_000_000, output: 0 },
      ]),
    );
    const cost = [
      ANTHROPIC_COST_HEADER,
      ...days.flatMap((date) => [
        `${date},claude-opus-5-5,standard,0-200k,uncached_input_tokens,4.000000,tokens,global,standard`,
        `${date},claude-opus-5-5,standard,0-200k,output_tokens,2.000000,tokens,global,standard`,
        `${date},${opts.billUnknownAs ?? "claude-unknown-9"},standard,0-200k,uncached_input_tokens,3.000000,tokens,global,standard`,
      ]),
    ].join("\n");
    return datasetOf([
      text("claude_api_tokens_2026_09_01_to_2026_09_10.csv", usage),
      text("claude_api_cost_2026_09_01_to_2026_09_10.csv", cost + "\n"),
    ]);
  }

  it("sets the unpriced model aside on both sides and compares the rest", () => {
    const r = reconcile(withUnknownModel(), defaultPrices);
    expect(r.status).toBe("match");
    expect(r.days).toHaveLength(10);
    for (const d of r.days) {
      expect(d.unpricedModels).toEqual(["claude-unknown-9"]);
      expect(d.listUsd).toBeCloseTo(6, 9);
      expect(d.billedUsd).toBeCloseTo(6, 9);
      expect(d.withinTolerance).toBe(true);
    }
    // Its billed rows are exactly what it cost: $3 × 10 of $90.
    expect(r.unpricedBilledUsd).toBeCloseTo(30, 9);
    expect(r.unpricedBilledShare).toBeCloseTo(1 / 3, 9);
  });

  it("doesn't set it aside when the cost file never names it, so a gap can't hide", () => {
    const r = reconcile(withUnknownModel({ billUnknownAs: "claude-other-name" }), defaultPrices);
    for (const d of r.days) expect(d.withinTolerance).toBeNull();
    expect(r.status).toBe("nothing-to-compare");
  });

  it("the alert says the unpriced spend is in the total as billed", () => {
    const report = audit(withUnknownModel(), {});
    expect(report.alerts.find((a) => a.kind === "unpriced")?.text).toBe(
      "33% of your billed spend is on usage we can't price yet (claude-unknown-9). It's in your spend as billed, but we can't check its prices, and no savings on it are counted.",
    );
    expect(report.coverage.reconciliation.text).toContain("claude-unknown-9 was set aside");
  });
});

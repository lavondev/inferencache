// Layer 7: price table tests. Schema, successors exist, cache read < input < cache write for
// every model, and every entry has a source and a check date. Plus lookup rules from 5.1.

import { describe, expect, it } from "vitest";
import rawTable from "../src/pricing/prices.json";
import { classKey, cls } from "../src/model/tokens";
import { familyOf, loadPriceTable, Prices, PriceTableSchema, defaultPriceTable } from "../src/pricing/table";
import { Pricer, BilledRates } from "../src/pricing/pricer";

const table = defaultPriceTable;
const prices = new Prices(table);

describe("price table schema", () => {
  it("prices.json validates", () => {
    expect(PriceTableSchema.safeParse(rawTable).success).toBe(true);
  });

  it("rejects a successor that doesn't exist", () => {
    const broken = { ...table, models: table.models.map((m) => (m.id === "claude-opus-4-8" ? { ...m, successor: "claude-opus-9" } : m)) };
    expect(() => loadPriceTable(broken)).toThrow(/successor/);
  });

  it("rejects negative prices and malformed class keys", () => {
    const negative = { ...table, models: [{ ...table.models[0]!, prices: [{ ...table.models[0]!.prices[0]!, perMTok: { "input:text:none:-": -1 } }] }] };
    expect(PriceTableSchema.safeParse(negative).success).toBe(false);
    const badKey = { ...table, models: [{ ...table.models[0]!, prices: [{ ...table.models[0]!.prices[0]!, perMTok: { input: 1 } }] }] };
    expect(PriceTableSchema.safeParse(badKey).success).toBe(false);
  });

  it("every successor and smaller model exists and is the same provider", () => {
    for (const m of table.models) {
      for (const link of [m.successor, m.smaller]) {
        if (link === null) continue;
        const target = prices.model(link);
        expect(target, `${m.id} → ${link}`).not.toBeNull();
        expect(target!.provider).toBe(m.provider);
      }
    }
  });
});

describe("every entry", () => {
  for (const m of table.models) {
    it(`${m.id}: has a source and a check date, and sane class prices`, () => {
      for (const p of m.prices) {
        expect(p.source.length).toBeGreaterThan(8);
        expect(p.checkedOn).toMatch(/^2026-\d{2}-\d{2}$/);
        const input = p.perMTok[classKey(cls.input())];
        const read = p.perMTok[classKey(cls.read())];
        const w5 = p.perMTok[classKey(cls.write("5m"))];
        const w1 = p.perMTok[classKey(cls.write("1h"))];
        const output = p.perMTok[classKey(cls.output())];
        expect(input).toBeGreaterThan(0);
        expect(output).toBeGreaterThan(0);
        if (read !== undefined) expect(read).toBeLessThan(input!);
        if (w5 !== undefined) expect(w5).toBeGreaterThan(input!);
        if (w1 !== undefined) expect(w1).toBeGreaterThan(w5!);
        if (m.provider === "anthropic") {
          expect(read).toBeDefined();
          expect(w5).toBeDefined();
          expect(w1).toBeDefined();
        }
      }
    });
  }
});

describe("lookup (5.1)", () => {
  it("tries the exact snapshot first, then the family, and keeps dots", () => {
    expect(familyOf("gpt-5.4-mini-2026-03-17")).toBe("gpt-5.4-mini");
    expect(familyOf("claude-opus-4-20250514")).toBe("claude-opus-4");
    expect(prices.model("gpt-image-1.5-2025-12-16")?.id).toBe("gpt-image-1.5");
    expect(prices.model("gpt-image-1-5")).toBeNull();
    const withSnapshot = new Prices(
      loadPriceTable({
        ...table,
        models: [
          ...table.models,
          { ...prices.model("gpt-4o")!, id: "gpt-4o-2024-05-13", successor: null, smaller: null, prices: [{ ...prices.model("gpt-4o")!.prices[0]!, perMTok: { "input:text:none:-": 5, "output:text:none:-": 15 } }] },
        ],
      }),
    );
    expect(withSnapshot.listPrice("gpt-4o-2024-05-13", cls.input(), "2026-11-01")).toBe(5);
    expect(withSnapshot.listPrice("gpt-4o-2024-08-06", cls.input(), "2026-11-01")).toBe(2.5);
  });

  it("maps display names to ids for cost files that show names", () => {
    expect(prices.idForName("Claude Opus 5.5")).toBe("claude-opus-5-5");
  });

  it("prices each date at the price in effect on it", () => {
    const opus = prices.model("claude-opus-5-5")!;
    const t = new Prices(
      loadPriceTable({
        ...table,
        models: table.models.map((m) =>
          m.id === opus.id ? { ...m, prices: [...m.prices, { ...m.prices[0]!, effectiveFrom: "2026-09-15", perMTok: { ...m.prices[0]!.perMTok, "input:text:none:-": 3 } }] } : m,
        ),
      }),
    );
    expect(t.listPrice("claude-opus-5-5", cls.input(), "2026-09-14")).toBe(4);
    expect(t.listPrice("claude-opus-5-5", cls.input(), "2026-09-15")).toBe(3);
  });

  it("a class or tier with no price is unpriced, never charged at another class's price", () => {
    const pricer = new Pricer(prices);
    const dims = { provider: "openai" as const, model: "gpt-5.5-pro", date: "2026-11-01", serviceTier: "standard" as const, contextWindow: null, speed: null, inferenceGeo: null };
    expect(pricer.unit(dims, cls.read()).ok).toBe(false);
    expect(pricer.unit({ ...dims, model: "gpt-5.4", serviceTier: "flex" }, cls.input()).ok).toBe(false);
    expect(pricer.unit({ ...dims, model: "gpt-5.4", serviceTier: "scale" }, cls.input()).ok).toBe(false);
    expect(pricer.unit({ ...dims, model: "gpt-5.4" }, cls.write("30m")).ok).toBe(false);
    expect(pricer.unit({ ...dims, model: "gpt-5.4", serviceTier: "batch" }, cls.input())).toEqual({ ok: true, usdPerMTok: 1.25, basis: "list" });
  });

  it("billed rates come before list prices", () => {
    const billed = new BilledRates([{ provider: "openai", model: "gpt-5.4", tokenClass: cls.input(), tier: "*", amountUsd: 2, tokens: 1_000_000 }]);
    const pricer = new Pricer(prices, billed);
    const dims = { provider: "openai" as const, model: "gpt-5.4", date: "2026-11-01", serviceTier: "standard" as const, contextWindow: null, speed: null, inferenceGeo: null };
    expect(pricer.unit(dims, cls.input())).toEqual({ ok: true, usdPerMTok: 2, basis: "billed" });
    expect(pricer.unit({ ...dims, serviceTier: "batch" }, cls.input())).toEqual({ ok: true, usdPerMTok: 1, basis: "billed" });
    expect(pricer.unit(dims, cls.output())).toEqual({ ok: true, usdPerMTok: 15, basis: "list" });
  });
});

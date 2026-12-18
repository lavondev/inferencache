// The daily price sync: adds what's missing, starts a new period for a changed price, and leaves anything doubtful
// for a person. Whatever it writes must still load as a price table.

import { describe, expect, it } from "vitest";
import rawTable from "../src/pricing/prices.json";
import rawGemini from "../../cache/src/gemini-prices.json";
import { describeChanges, displayName, syncPrices } from "../scripts/price-sync-core.mjs";
import { PriceTableSchema } from "../src/pricing/table";

const TODAY = "2026-12-17";
const perToken = (perMTok: number) => perMTok / 1_000_000;
const entry = (provider: string, input: number, output: number, read?: number) => ({
  litellm_provider: provider,
  mode: "chat",
  input_cost_per_token: perToken(input),
  output_cost_per_token: perToken(output),
  ...(read === undefined ? {} : { cache_read_input_token_cost: perToken(read) }),
});
/** LiteLLM's map holds thousands of entries; padding keeps the size check from rejecting a small test map. */
const map = (entries: Record<string, object>) => ({
  ...Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`other-${i}`, { litellm_provider: "bedrock" }])),
  ...entries,
});
const run = (entries: Record<string, object>) => syncPrices(map(entries), rawTable, rawGemini, TODAY);
const priceOf = (models: { id: string; prices: { perMTok: Record<string, number> }[] }[], id: string) => models.find((m) => m.id === id)?.prices;

describe("price sync", () => {
  it("adds a model it has no price for, and the table still validates", () => {
    const { main, changes } = run({ "gpt-9-test": entry("openai", 3, 12, 0.3) });
    expect(changes).toEqual([expect.objectContaining({ kind: "added", id: "gpt-9-test", provider: "openai" })]);
    expect(priceOf(main.models, "gpt-9-test")).toEqual([
      { effectiveFrom: null, source: "https://developers.openai.com/api/docs/pricing", checkedOn: TODAY, perMTok: { "input:text:none:-": 3, "output:text:none:-": 12, "input:text:read:-": 0.3 } },
    ]);
    expect(PriceTableSchema.safeParse(main).success).toBe(true);
    expect(main.version).toBe(TODAY);
  });

  it("files Gemini API models under their bare id in the Gemini table", () => {
    const { gemini, main, changes } = run({ "gemini/gemini-9-test": entry("gemini", 1, 4, 0.1) });
    expect(changes.map((c) => c.id)).toEqual(["gemini-9-test"]);
    expect(gemini.models.at(-1)).toMatchObject({ id: "gemini-9-test", provider: "google" });
    expect(main.models).toHaveLength(rawTable.models.length);
  });

  it("starts a new period for a changed price and keeps the old one", () => {
    const { main, changes } = run({ "gpt-5.6-sol": entry("openai", 6, 36, 0.6) });
    expect(changes).toEqual([expect.objectContaining({ kind: "changed", id: "gpt-5.6-sol" })]);
    const prices = priceOf(main.models, "gpt-5.6-sol")!;
    expect(prices).toHaveLength(2);
    expect(prices[0]!.perMTok["input:text:none:-"]).toBe(5);
    expect(prices[1]).toMatchObject({ effectiveFrom: TODAY, perMTok: { "input:text:none:-": 6, "output:text:none:-": 36 } });
    expect(PriceTableSchema.safeParse(main).success).toBe(true);
  });

  it("changes nothing when prices match, or a variant costs what its base model does", () => {
    const { changes } = run({ "gpt-5.6-sol": entry("openai", 5, 30, 0.5), "gpt-5.6-sol-healthcare": entry("openai", 5, 30, 0.5) });
    expect(changes).toEqual([]);
  });

  it("compares with the price in effect today, not a scheduled one", () => {
    expect(run({ "gemini/gemini-3.6-flash": entry("gemini", 0.75, 3.75, 0.075) }).changes).toEqual([]);
    expect(run({ "gemini/gemini-3.6-flash": entry("gemini", 0.8, 4, 0.08) }).changes).toEqual([expect.objectContaining({ kind: "skipped" })]);
  });

  it("leaves a tenfold change for a person", () => {
    const { main, changes } = run({ "gpt-5.6-sol": entry("openai", 50, 300, 5) });
    expect(changes).toEqual([expect.objectContaining({ kind: "skipped", id: "gpt-5.6-sol" })]);
    expect(priceOf(main.models, "gpt-5.6-sol")).toHaveLength(1);
  });

  it("ignores dated snapshots, aliases, other providers and other model families", () => {
    const { changes } = run({
      "gpt-9-test-2026-12-01": entry("openai", 3, 12),
      "claude-fable-latest": entry("anthropic", 3, 12),
      "anthropic.claude-opus-9": entry("bedrock_converse", 3, 12),
      "text-embedding-9": entry("openai", 3, 12),
      "gpt-9-image": { ...entry("openai", 3, 12), mode: "image_generation" },
    });
    expect(changes).toEqual([]);
  });

  it("refuses a file too small to be the real map", () => {
    expect(() => syncPrices({ a: {} }, rawTable, rawGemini, TODAY)).toThrow(/too few entries/);
  });

  it("names models the way the table does", () => {
    expect(displayName("gpt-6.3-astra")).toBe("GPT-6.3 Astra");
    expect(displayName("claude-opus-5-6")).toBe("Claude Opus 5.6");
    expect(displayName("gemini-4-argon")).toBe("Gemini 4 Argon");
  });

  it("describes each change with a link to the official page", () => {
    const text = describeChanges(run({ "gpt-9-test": entry("openai", 3, 12) }).changes);
    expect(text).toContain("`gpt-9-test` (openai): input $3, output $12. [Official prices](https://developers.openai.com/api/docs/pricing)");
  });
});

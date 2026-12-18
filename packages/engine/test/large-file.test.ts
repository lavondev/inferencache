// Layer 5, continued: a generated 1-million-row file (never committed) must parse in under
// 10 s with flat memory. Kept in its own file so mutation testing can skip it.

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { audit, ingest } from "../src";

const nativeUtf8 = (b: Uint8Array): string | null => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return null;
  }
};

describe("1-million-row file", () => {
  it("parses in under 10 s with flat memory", () => {
    const header =
      "usage_date_utc,model_version,api_key,workspace,usage_type,context_window,usage_input_tokens_no_cache,usage_input_tokens_cache_write_5m,usage_input_tokens_cache_write_1h,usage_input_tokens_cache_read,usage_output_tokens,web_search_count,inference_geo,speed\n";
    const models = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-4-5"];
    const parts: string[] = [header];
    const ROWS = 1_000_000;
    for (let i = 0; i < ROWS; i++) {
      const day = String((i % 30) + 1).padStart(2, "0");
      parts.push(`2026-09-${day},${models[i % 3]},job-${i % 97},Default,standard,0-200k,${1000 + (i % 500)},0,0,${i % 300},${100 + (i % 50)},0,global,standard\n`);
    }
    const bytes = new Uint8Array(Buffer.from(parts.join("")));
    parts.length = 0;

    // Retained memory needs a forced collection before each reading; without it, the heap
    // delta counts garbage that simply hasn't been collected yet.
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    gc();
    const heapBefore = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    // As in the browser worker, which passes the native strict UTF-8 decoder.
    const r = ingest([{ name: "big.csv", bytes }], { utf8Decoder: nativeUtf8 });
    const elapsed = performance.now() - t0;
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const report = audit(r.dataset);
    const total = performance.now() - t0;
    gc();
    const heapGrowth = process.memoryUsage().heapUsed - heapBefore;

    console.log(`1M rows: ingest ${(elapsed / 1000).toFixed(2)} s, ingest + audit ${(total / 1000).toFixed(2)} s, retained heap ${(heapGrowth / 1e6).toFixed(1)} MB, file ${(bytes.length / 1e6).toFixed(0)} MB`);
    expect(total).toBeLessThan(10_000);
    expect(r.dataset.coverage.rows).toBe(ROWS);
    // Flat memory: the dataset holds one fact per grain (30 days × 97 keys × 3 models at most), not one per row.
    expect(r.dataset.usage.length).toBeLessThanOrEqual(30 * 97 * 3);
    expect(report.spend.monthlyUsd).toBeGreaterThan(0);
    // What the audit keeps is the per-grain dataset and the report: a few MB. Anything kept per
    // row (a million facts or row arrays) would retain hundreds of MB.
    expect(heapGrowth).toBeLessThan(50 * 1024 * 1024);
  }, 60_000);
});

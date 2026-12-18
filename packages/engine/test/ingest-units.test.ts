// Unit tests for ingest: decoding, number and date detection, line items, the registry rule
// that every adapter has a real fixture, and multi-file uploads.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ingest } from "../src";
import { detectDateFormat, parseDate } from "../src/ingest/date-format";
import { decode, decodeUtf8Fatal, MAX_FILE_BYTES } from "../src/ingest/decode";
import { guessMapping } from "../src/ingest/formats/mapping";
import { parseLineItem } from "../src/ingest/formats/openai";
import { matchingAdapters, REGISTRY } from "../src/ingest/formats/registry";
import { evidenceOf, parseNumber } from "../src/ingest/numbers";
import { periodFromFileName } from "../src/ingest/ingest";
import { nameSignal, nameWords } from "../src/checks/names";
import { REAL, REAL_FILES, anthropicUsageCsv, real, run, septemberDays, text } from "./helpers";

describe("registry", () => {
  it("every adapter has at least one real fixture, and each exists", () => {
    for (const a of REGISTRY) {
      expect(a.fixtures.length, a.id).toBeGreaterThan(0);
      for (const f of a.fixtures) expect(existsSync(join(REAL, f)), f).toBe(true);
    }
  });

  it("no two adapters match the same real header", () => {
    for (const a of REGISTRY) expect(matchingAdapters([...a.required, ...a.optional]).map((x) => x.id)).toEqual([a.id]);
  });

  it("an unknown layout gets the mapping step with guesses, never a silent mapping", () => {
    const r = ingest([text("x.csv", "Date,Model,API Key,Input Tokens,Cache Read Input Tokens,Output Tokens\n2026-09-01,claude-opus-5-5,a,1,0,1\n")]);
    expect(r.ok).toBe(false);
    if (!r.ok && r.problems[0]!.kind === "needs-mapping") {
      expect(r.problems[0]!.providerGuess).toBe("anthropic");
      expect(r.problems[0]!.guesses).toMatchObject({ date: "Date", model: "Model", cacheRead: "Cache Read Input Tokens", output: "Output Tokens" });
    } else throw new Error("expected needs-mapping");
    expect(guessMapping(["usage_date", "model", "key_name"]).apiKey).toBe("key_name");
  });
});

describe("decode", () => {
  const ascii = "a,b\n1,2\n";
  it("reads UTF-8 with and without a BOM, and UTF-16 LE and BE", () => {
    expect(decode(new Uint8Array(Buffer.from(ascii))).text).toBe(ascii);
    expect(decode(new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from(ascii)])).text).toBe(ascii);
    const le = Buffer.from(ascii, "utf16le");
    expect(decode(new Uint8Array([0xff, 0xfe, ...le])).encoding).toBe("utf-16le");
    expect(decode(new Uint8Array([0xff, 0xfe, ...le])).text).toBe(ascii);
    const be = Buffer.from(le).swap16();
    expect(decode(new Uint8Array([0xfe, 0xff, ...be])).text).toBe(ascii);
  });

  it("decodes multi-byte UTF-8 exactly and rejects invalid sequences", () => {
    const s = "Café – 日本 🚀";
    expect(decodeUtf8Fatal(new Uint8Array(Buffer.from(s)))).toBe(s);
    expect(decodeUtf8Fatal(new Uint8Array([0xc0, 0xaf]))).toBeNull(); // overlong
    expect(decodeUtf8Fatal(new Uint8Array([0xed, 0xa0, 0x80]))).toBeNull(); // surrogate
    expect(decodeUtf8Fatal(new Uint8Array([0xe2, 0x82]))).toBeNull(); // cut off
  });

  it("falls back to Windows-1252 with a warning", () => {
    const d = decode(new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x80]));
    expect(d.encoding).toBe("windows-1252");
    expect(d.text).toBe("Café€");
    expect(d.warnings).toHaveLength(1);
  });

  it("an injected native decoder gives the same results as the built-in one", () => {
    const native = (b: Uint8Array) => {
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(b);
      } catch {
        return null;
      }
    };
    for (const bytes of [
      new Uint8Array(Buffer.from("a,b\nCafé – 日本 🚀,2\n")),
      new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from("a,b\n1,2\n")]),
      new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x80]),
    ]) {
      expect(decode(bytes, native)).toEqual(decode(bytes));
    }
  });

  it("rejects files over 200 MB with a clear message", () => {
    expect(() => decode({ length: MAX_FILE_BYTES + 1 } as unknown as Uint8Array)).toThrow(/limit is 200 MB/);
  });
});

describe("numbers", () => {
  it("reads every separator style", () => {
    expect(parseNumber("1,234.5", "dot")).toBe(1234.5);
    expect(parseNumber("1.234,5", "comma")).toBe(1234.5);
    expect(parseNumber("1 234,5", "comma")).toBe(1234.5);
    expect(parseNumber("1 234,5", "comma")).toBe(1234.5);
    expect(parseNumber("16.0", "dot")).toBe(16);
    expect(parseNumber("0E-6176", "dot")).toBe(0);
    expect(parseNumber("0.08095955000000000000000000000", "dot")).toBeCloseTo(0.08095955, 12);
    expect(parseNumber("-12.50", "dot")).toBe(-12.5);
    expect(parseNumber("1,23", "dot")).toBeNull();
    expect(parseNumber("abc", "dot")).toBeNull();
    expect(parseNumber("Infinity", "dot")).toBeNull();
  });

  it("classifies evidence per value", () => {
    expect(evidenceOf("1,234.5")).toBe("dot");
    expect(evidenceOf("1.234,5")).toBe("comma");
    expect(evidenceOf("1.234")).toBe("either");
    expect(evidenceOf("1.234.567")).toBe("comma");
    expect(evidenceOf("16.0")).toBe("dot");
    expect(evidenceOf("1234")).toBe("none");
  });

  it("an ambiguous count column picks the style that makes whole numbers", () => {
    const csv = (n: string) =>
      anthropicUsageCsv(septemberDays(3).map((date) => ({ date, model: "claude-opus-5-5", key: "a", uncached: 0, output: 0 }))).replace(/,0,0,0,0,0,0,global/g, `,${n},0,0,0,0,0,global`);
    const comma = run([text("a.csv", csv('"1,000"'))]);
    expect(comma.dataset.usage[0]!.tokens.find((t) => t.cache === "none" && t.direction === "input")!.count).toBe(1000);
  });
});

describe("dates", () => {
  it("parses every candidate format and converts offsets to UTC", () => {
    expect(parseDate("2026-11-07T00:00:00", "iso")?.date.toString()).toBe("2026-11-07");
    expect(parseDate("2026-11-01T00:00:00+00:00", "iso")?.date.toString()).toBe("2026-11-01");
    expect(parseDate("2026-11-01T01:00:00+05:00", "iso")?.date.toString()).toBe("2026-10-31");
    expect(parseDate("1793491200", "unix-s")?.date.toString()).toBe("2026-11-01");
    expect(parseDate("1793491200000", "unix-ms")?.date.toString()).toBe("2026-11-01");
    expect(parseDate("9/13/2026", "mdy")?.date.toString()).toBe("2026-09-13");
    expect(parseDate("13/09/2026", "dmy")?.date.toString()).toBe("2026-09-13");
    expect(parseDate("13.09.2026", "dmy")?.date.toString()).toBe("2026-09-13");
    expect(parseDate("2026-13-01", "iso")).toBeNull();
    expect(parseDate("2/30/2026", "mdy")).toBeNull();
  });

  it("detects per column, with the continuous-day tie-break", () => {
    expect(detectDateFormat(["13/09/2026", "1/09/2026"])).toMatchObject({ ok: true, format: "dmy" });
    expect(detectDateFormat(["9/13/2026", "9/1/2026"])).toMatchObject({ ok: true, format: "mdy" });
    const run1to12 = Array.from({ length: 12 }, (_, i) => `${i + 1}/09/2026`);
    expect(detectDateFormat(run1to12)).toMatchObject({ ok: true, format: "dmy", tieBreak: true });
    expect(detectDateFormat(["01/02/2026", "03/04/2026"])).toMatchObject({ ok: false, reason: "ambiguous" });
    expect(detectDateFormat(["2026-09-01", "not a date"])).toMatchObject({ ok: false, reason: "unreadable", samples: ["not a date"] });
  });

  it("reads the period from provider file names", () => {
    expect(periodFromFileName("claude_api_tokens_2026_11_02_to_2026_12_01.csv")).toEqual({ start: "2026-11-02", end: "2026-12-01" });
    expect(periodFromFileName("cost_2026-11-01_2026-12-01 (1).csv")).toEqual({ start: "2026-11-01", end: "2026-12-01" });
    expect(periodFromFileName("export.csv")).toBeNull();
  });
});

describe("OpenAI line items", () => {
  it("splits at the last comma; the modality suffix is optional", () => {
    expect(parseLineItem("gpt-5.4-mini-2026-03-17, cached input")).toEqual({ model: "gpt-5.4-mini-2026-03-17", modality: null, className: "cached input" });
    expect(parseLineItem("gpt-image-1.5-2025-12-16 image, output")).toEqual({ model: "gpt-image-1.5-2025-12-16", modality: "image", className: "output" });
    expect(parseLineItem("nonsense")).toBeNull();
  });

  it("an unseen class is unpriced and reported, never guessed", () => {
    const lines = text(
      "cost.csv",
      "start_time,end_time,start_time_iso,end_time_iso,amount_value,amount_currency,quantity,quantity_unit,line_item,user_id,api_key_id,project_id,organization_id,project_name,organization_name,user_email,api_source\n" +
        '1794009600,1794096000,,,0.5,usd,1000.0,tokens,"gpt-5.4-mini-2026-03-17, batch input",,key_1,proj_1,org-1,P,Org,,\n',
    );
    const r = ingest([lines]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.dataset.cost[0]!.tokenClass).toBeNull();
      expect(r.dataset.cost[0]!.unknownValues).toEqual(["line_item_class=batch input"]);
    }
  });
});

describe("multi-file upload", () => {
  it("merges files of one format and removes duplicate day buckets", () => {
    const days = septemberDays(30);
    const rows = (from: number, to: number) => days.slice(from, to).map((date) => ({ date, model: "claude-opus-5-5", key: "nightly-etl", uncached: 1_000_000 }));
    const a = text("claude_api_tokens_2026_09_01_to_2026_09_20.csv", anthropicUsageCsv(rows(0, 20)));
    const b = text("claude_api_tokens_2026_09_11_to_2026_09_30.csv", anthropicUsageCsv(rows(10, 30)));
    const { dataset, report } = run([a, b]);
    expect(dataset.coverage.periodDays).toBe(30);
    expect(dataset.coverage.duplicateDayRows).toBe(10);
    expect(report.spend.monthlyUsd).toBeCloseTo(4 * 30, 9);
  });

  it("a usage file and a cost file are each detected and used together", () => {
    const { dataset } = run([real(REAL_FILES.openaiActivity), real(REAL_FILES.openaiCost)]);
    expect(dataset.files.map((f) => f.format).sort()).toEqual(["openai-activity", "openai-cost"]);
    expect(dataset.capabilities).toContain("hasBilledCost");
  });
});

describe("name matching", () => {
  it("splits on separators and camelCase, and matches whole words", () => {
    expect(nameWords("nightly-enrichment")).toEqual(["nightly", "enrichment"]);
    expect(nameWords("nightlyEnrichmentJob")).toEqual(["nightly", "enrichment", "job"]);
    expect(nameSignal(nameWords("job-board-search"))).toEqual({ background: ["job"], interactive: ["board", "search"] });
    expect(nameSignal(nameWords("reindexer"))).toEqual({ background: [], interactive: [] });
  });
});

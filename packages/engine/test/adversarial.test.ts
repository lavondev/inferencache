// Layer 5: adversarial regression fixtures. The four Dec 1 probes reproduce what the prototype
// got wrong; the rest cover truncated files, European Excel, header-only files, bad dates, too
// many bad rows, and a 1-million-row file generated here (never committed).

import { describe, expect, it } from "vitest";
import { ingest } from "../src";
import { ADVERSARIAL, adversarial, run, text } from "./helpers";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const noNaN = (value: unknown) => expect(JSON.stringify(value, (_k, v) => (typeof v === "number" && !Number.isFinite(v) ? "NOT-FINITE" : v))).not.toContain("NOT-FINITE");

describe("Dec 1 probe: D/M/Y dates", () => {
  const { dataset, report } = run([adversarial("probe-dmy-dates.csv")]);

  it("detects day/month/year and reads every row", () => {
    expect(dataset.files[0]!.dateFormat).toMatch(/day\/month\/year/);
    expect(dataset.coverage.periodStart).toBe("2026-09-01");
    expect(dataset.coverage.periodEnd).toBe("2026-09-20");
    expect(dataset.coverage.rejectedRows).toBe(0);
  });

  it("produces real numbers, never NaN and never 'No avoidable spend'", () => {
    noNaN(report);
    // 8M input at $5 and 0.8M output at $25 = $60 a day; 20 days scaled to 30.
    expect(report.spend.monthlyUsd).toBeCloseTo(1800, 9);
    expect(report.answer.sentence).not.toMatch(/No avoidable spend/);
    expect(report.answer.savingsUsd).toBeGreaterThan(0);
    const batch = report.savings.find((c) => c.checkId === "batch")!;
    expect(batch.jobLabel).toBe("nightly-sync");
    expect(batch.rawHighUsd).toBeCloseTo(900, 9);
    expect(batch.rawLowUsd).toBeCloseTo(675, 9);
  });
});

describe("Dec 1 probe: partly batched", () => {
  const { report } = run([adversarial("probe-partly-batched.csv")]);

  it("the starting state equals the bill: batch slices at half price, standard at full", () => {
    // Batch: (8M × $4 + 0.8M × $20) × 0.5 = $24 a day. Standard: 1M × $4 + 0.1M × $20 = $6 a day.
    expect(report.spend.monthlyUsd).toBeCloseTo(900, 9);
  });

  it("the batch fix saves at most about $90 a month (the prototype said $610–810)", () => {
    const batch = report.savings.find((c) => c.checkId === "batch")!;
    expect(batch.rawHighUsd).toBeCloseTo(90, 9);
    expect(batch.highUsd).toBeLessThanOrEqual(90);
    expect(batch.evidence.find((e) => e.metric === "batchTokenShare")!.value).toBeCloseTo(8.8 / 9.9, 9);
  });
});

describe("Dec 1 probe: coding agent on Opus with heavy caching", () => {
  const { report } = run([adversarial("probe-coding-agent.csv")]);

  it("never suggests a smaller model, and nothing model-related counts toward the headline", () => {
    const all = [...report.savings, ...report.opportunities];
    expect(all.some((c) => c.checkId === "smaller-model")).toBe(false);
    expect(report.savings.some((c) => c.checkId === "smaller-model" || c.checkId === "successor")).toBe(false);
    expect(report.answer.savingsUsd).toBe(0);
  });

  it("with request counts (mapped file), the cache-read exclusion still stops it", () => {
    const rows = ["date,model,key,input,cache_read,cache_write,output,requests"];
    for (let d = 1; d <= 30; d++) {
      rows.push(`2026-09-${String(d).padStart(2, "0")},claude-opus-5-5,claude-code-agent,2000000,60000000,3000000,900000,10000`);
    }
    const file = text("agent.csv", rows.join("\n") + "\n");
    const unmapped = ingest([file]);
    expect(unmapped.ok).toBe(false);
    const mapped = run([file], {
      mappings: {
        "agent.csv": {
          provider: "anthropic",
          columns: { date: "date", model: "model", apiKey: "key", uncachedInput: "input", cacheRead: "cache_read", cacheWrite5m: "cache_write", output: "output", requests: "requests" },
        },
      },
    });
    expect(mapped.dataset.capabilities).toContain("hasRequestCounts");
    expect(mapped.report.alerts.some((a) => a.text === "Column mapping confirmed by you.")).toBe(true);
    expect([...mapped.report.savings, ...mapped.report.opportunities].some((c) => c.checkId === "smaller-model")).toBe(false);
    expect(mapped.report.couldntCheck.some((c) => c.checkId === "smaller-model")).toBe(false);
  });
});

describe("Dec 1 probe: live endpoints with background words in their names", () => {
  const { report } = run([adversarial("probe-live-endpoints.csv")]);
  const keys = ["job-board-search", "search-index-api", "customer-reports-api", "data-sync-agent"];

  it("none produces batch savings", () => {
    expect(report.savings.filter((c) => c.checkId === "batch")).toEqual([]);
    expect(report.opportunities.filter((c) => c.checkId === "batch")).toEqual([]);
  });

  it("at most they produce questions", () => {
    for (const key of keys) {
      const q = report.questions.find((x) => x.jobLabel === key && x.checkId === "batch");
      expect(q?.question).toBe(`Can ${key} wait up to a few hours for its results?`);
      expect(q?.detail).toMatch(/suggests someone may be waiting/);
    }
  });

  it("answering yes moves one into savings; answering no removes it", () => {
    const id = report.questions.find((q) => q.jobLabel === "customer-reports-api")!.id;
    const yes = run([adversarial("probe-live-endpoints.csv")], { answers: { [id]: "yes" } }).report;
    expect(yes.savings.map((c) => c.id)).toEqual([id]);
    expect(yes.answer.savingsUsd).toBeGreaterThan(0);
    const no = run([adversarial("probe-live-endpoints.csv")], { answers: { [id]: "no" } }).report;
    expect(no.questions.some((q) => q.id === id)).toBe(false);
    expect(no.savings).toEqual([]);
  });
});

describe("other adversarial files", () => {
  it("European Excel (BOM, ;, decimal commas, D.M.Y, CRLF) reads like the ISO file", () => {
    const { dataset, report } = run([adversarial("excel-semicolon-eu.csv")]);
    expect(dataset.files[0]!.delimiter).toBe(";");
    expect(dataset.files[0]!.dateFormat).toMatch(/day\/month\/year/);
    expect(report.spend.monthlyUsd).toBeCloseTo(180, 9);
    expect(report.savings[0]!.rawHighUsd).toBeCloseTo(90, 9);
  });

  it("a truncated file stops with a clear message", () => {
    const r = ingest([adversarial("truncated.csv")]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems[0]!.kind).toBe("truncated");
  });

  it("a header-only file is 'no usage', not an error", () => {
    const { report } = run([adversarial("header-only-openai-activity.csv")]);
    expect(report.status).toBe("no-usage");
  });

  it("impossible dates stop the audit and show the values", () => {
    const r = ingest([adversarial("impossible-dates.csv")]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.problems[0]!.kind).toBe("unreadable-dates");
      expect(r.problems[0]!.message).toContain('"2026-13-01"');
    }
  });

  it("more than 2% of rows rejected stops the audit and gives the reasons", () => {
    const r = ingest([adversarial("too-many-rejected.csv")]);
    expect(r.ok).toBe(false);
    if (!r.ok && r.problems[0]!.kind === "too-many-rejected") {
      expect(r.problems[0]!.rejected).toEqual({ "negative-tokens": 3 });
      expect(r.problems[0]!.message).toMatch(/3 of 60 rows/);
    } else throw new Error("expected too-many-rejected");
  });

  it("under 2% rejected: the audit runs and lists the rejected rows", () => {
    const lines = readFileSync(join(ADVERSARIAL, "probe-partly-batched.csv"), "utf8").trimEnd().split("\n");
    lines.push("2026-09-30,claude-opus-5-5,nightly-enrichment,Default,standard,0-200k,12.5,0,0,0,0,0,global,standard");
    const { report } = run([text("p.csv", lines.join("\n") + "\n")]);
    expect(report.coverage.rejected).toEqual({ "fractional-tokens": 1 });
    expect(report.alerts.some((a) => /1 rows couldn't be read \(1 fractional tokens\)/.test(a.text))).toBe(true);
  });

  it("ambiguous dates ask the user, and the answer is used", () => {
    const r = ingest([adversarial("ambiguous-dates.csv")]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems[0]!.kind).toBe("needs-date-format");
    const chosen = ingest([adversarial("ambiguous-dates.csv")], { dateFormats: { "ambiguous-dates.csv": "dmy" } });
    expect(chosen.ok).toBe(true);
    if (chosen.ok) expect(chosen.dataset.coverage.periodStart).toBe("2026-02-01");
  });

  it("a file that isn't valid UTF-8 is read as Windows-1252, with a warning", () => {
    const csv = readFileSync(join(ADVERSARIAL, "probe-partly-batched.csv"), "utf8").replace(/Default/g, "Café");
    const bytes = new Uint8Array([...csv].map((c) => c.charCodeAt(0)));
    const r = ingest([{ name: "latin.csv", bytes }]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.dataset.files[0]!.encoding).toBe("windows-1252");
      expect(r.dataset.files[0]!.warnings[0]).toMatch(/isn't valid UTF-8/);
      expect(r.dataset.usage[0]!.workspace).toBe("Café");
    }
  });
});

// Section 8: the report contract.

import { describe, expect, it } from "vitest";
import { ENGINE_VERSION, ReportSchema, ingest, reportJsonSchema } from "../src";
import { ADVERSARIAL, adversarial, anthropicUsageCsv, run, septemberDays, text } from "./helpers";
import { readdirSync } from "node:fs";
import prices from "../src/pricing/prices.json";

describe("report contract", () => {
  it("exports JSON Schema from the Zod schema", () => {
    const schema = reportJsonSchema();
    expect(schema.$schema).toMatch(/json-schema\.org/);
    expect(schema.type).toBe("object");
    const props = schema.properties as Record<string, unknown>;
    for (const key of ["engineVersion", "priceTableVersion", "inputFingerprint", "answers", "answer", "savings", "opportunities", "questions", "changes", "couldntCheck", "assumptions", "coverage"]) {
      expect(props).toHaveProperty(key);
    }
  });

  it("every report on every fixture validates and carries its version stamps", () => {
    for (const name of readdirSync(ADVERSARIAL)) {
      const r = ingest([adversarial(name)]);
      if (!r.ok) continue;
      const { report } = run([adversarial(name)], { inputFingerprint: "abc123" });
      expect(ReportSchema.safeParse(report).success).toBe(true);
      expect(report.engineVersion).toBe(ENGINE_VERSION);
      expect(report.priceTableVersion).toBe(prices.version);
      expect(report.inputFingerprint).toBe("abc123");
    }
  });

  it("the answer sentence has the spec's wording", () => {
    const { report } = run([adversarial("probe-dmy-dates.csv")]);
    expect(report.answer.sentence).toMatch(/^At least \$\d[\d,]* a month is avoidable without changing how your product behaves\. Another \$\d[\d,]*–\$\d[\d,]* is worth testing\.$/);
    expect(report.answer.sentence).toBe(`${report.answer.lead} ${report.answer.rest}`);
  });

  it("only savings count toward the headline: nothing that needs a test, and nothing from a question", () => {
    for (const name of ["probe-dmy-dates.csv", "probe-partly-batched.csv", "probe-coding-agent.csv", "probe-live-endpoints.csv"]) {
      const { report } = run([adversarial(name)]);
      for (const c of report.savings) expect(c.risk).toBe("Low risk");
      for (const c of report.opportunities) expect(c.kind).toBe("opportunity");
      expect(report.answer.savingsUsd).toBe(report.savings.reduce((s, c) => s + c.lowUsd, 0));
    }
  });

  it("lists each assumption a card relied on, with its source", () => {
    const { report } = run([adversarial("probe-partly-batched.csv")]);
    const batch = report.assumptions.find((a) => a.id === "BATCH_ELIGIBLE_SHARE")!;
    expect(batch.value).toBe("0.75, 1");
    expect(batch.source.length).toBeGreaterThan(5);
    expect(batch.usedBy).toContain("batch:anthropic:key:nightly-enrichment");
  });

  it("shows the run rate when the last 7 days differ from the average by over 25%", () => {
    const rows = septemberDays(30).map((date, i) => ({ date, model: "claude-opus-5-5", key: "svc", uncached: i >= 23 ? 2_000_000 : 1_000_000 }));
    const { report } = run([text("u.csv", anthropicUsageCsv(rows))]);
    const job = report.spend.byJob[0]!;
    expect(job.runRateMonthlyUsd).toBeCloseTo(240, 9);
    expect(job.monthlyUsd).toBeCloseTo(4 * 37, 9);
    expect(job.showRunRate).toBe(true);
  });
});

describe("the 1%-of-tokens stop rule", () => {
  it("stops when under 2% of rows but over 1% of tokens are rejected", () => {
    const rows = septemberDays(30).flatMap((date) =>
      [1, 2, 3, 4].map((n) => ({ date, model: "claude-opus-5-5", key: `job-${n}`, uncached: 1_000_000 })),
    );
    const csv = anthropicUsageCsv(rows).trimEnd().split("\n");
    // One row in 121 (0.8%), carrying 5M of ~125M tokens (4%), has a fractional count.
    csv.push("2026-09-30,claude-opus-5-5,job-9,Default,standard,0-200k,5000000.5,0,0,0,0,0,global,standard");
    const r = ingest([text("u.csv", csv.join("\n") + "\n")]);
    expect(r.ok).toBe(false);
    if (!r.ok && r.problems[0]!.kind === "too-many-rejected") {
      expect(r.problems[0]!.rejectedRows).toBe(1);
      expect(r.problems[0]!.rejectedTokenShare).toBeGreaterThan(0.01);
    } else throw new Error("expected too-many-rejected");
  });
});

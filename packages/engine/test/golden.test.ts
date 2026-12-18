// Layer 1: golden tests on every real, anonymized export in fixtures/real/. Each assertion is a
// fact from fixtures/real/README.md, checked by hand on Dec 1, 2026.
//
// Scope, stated plainly: the OpenAI files have data rows. The three Anthropic files are real
// headers with no rows, so Anthropic parsing is verified only against real headers and the
// value lists in Anthropic's API reference.

import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { audit, ingest } from "../src";
import { loadPriceTable, Prices, defaultPriceTable } from "../src/pricing/table";
import { reconcile } from "../src/pricing/reconcile";
import { REGISTRY } from "../src/ingest/formats/registry";
import { REAL, REAL_FILES, datasetOf, real, run } from "./helpers";

const RECONCILED_DAYS = ["2026-11-07", "2026-11-08", "2026-11-09", "2026-11-13", "2026-11-16", "2026-11-17", "2026-11-18"];

const pricesWithoutImageModel = new Prices(
  loadPriceTable({ ...defaultPriceTable, models: defaultPriceTable.models.filter((m) => m.id !== "gpt-image-1.5") }),
);

describe("every real fixture is read by exactly one adapter", () => {
  const files = readdirSync(REAL).filter((n) => n.endsWith(".csv"));

  it("covers all six real files", () => {
    expect(files.sort()).toEqual(Object.values(REAL_FILES).sort());
  });

  for (const name of files) {
    it(`${name}: one adapter, listed as its fixture`, () => {
      const owner = REGISTRY.filter((a) => a.fixtures.includes(name));
      expect(owner).toHaveLength(1);
      const r = ingest([real(name)]);
      if (name === REAL_FILES.claudeCodeTeam) {
        expect(r.ok).toBe(false);
        return;
      }
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.dataset.files[0]!.format).toBe(owner[0]!.id);
    });
  }

  it("detects by headers, never by file name", () => {
    for (const name of files) {
      const plain = ingest([real(name, "export.csv")]);
      const named = ingest([real(name)]);
      expect(plain.ok).toBe(named.ok);
      if (plain.ok && named.ok) expect(plain.dataset.files[0]!.format).toBe(named.dataset.files[0]!.format);
    }
  });
});

describe("OpenAI period: 31 daily buckets, from the empty-day rows", () => {
  for (const name of [REAL_FILES.openaiActivity, REAL_FILES.openaiCost, REAL_FILES.openaiLineItems]) {
    it(name, () => {
      const d = datasetOf([real(name)]);
      expect(d.coverage.periodStart).toBe("2026-11-01");
      expect(d.coverage.periodEnd).toBe("2026-12-01");
      expect(d.coverage.periodDays).toBe(31);
      expect(d.coverage.periodSource).toBe("empty-day-rows");
      expect(d.files[0]!.rows).toBe(name === REAL_FILES.openaiLineItems ? 59 : name === REAL_FILES.openaiActivity ? 34 : 31);
    });
  }

  it("keeps the period even when the file is renamed (the prototype said 13 days)", () => {
    const d = datasetOf([real(REAL_FILES.openaiActivity, "renamed.csv")]);
    expect(d.coverage.periodDays).toBe(31);
    expect(d.coverage.daysWithUsage).toBe(8);
  });

  it("scales a month by the 31-day period, not the days with usage", () => {
    const { report } = run([real(REAL_FILES.openaiActivity)]);
    const periodTotal = report.spend.monthlyUsd * (31 / 30);
    // Every token at list price, summed over the period: $1.22377 billed.
    expect(periodTotal).toBeCloseTo(1.22376895, 8);
  });
});

describe("daily reconciliation: activity at list price against the ungrouped cost file", () => {
  const dataset = datasetOf([real(REAL_FILES.openaiActivity), real(REAL_FILES.openaiCost)]);

  it("matches to 8 decimal places on Nov 7, 8, 9, 13, 16, 17 and 18", () => {
    const r = reconcile(dataset, pricesWithoutImageModel);
    for (const date of RECONCILED_DAYS) {
      const day = r.days.find((d) => d.date === date)!;
      expect(day.withinTolerance).toBe(true);
      expect(Math.abs(day.listUsd - day.billedUsd)).toBeLessThan(5e-9);
    }
  });

  it("on Nov 19 the gap is exactly gpt-image-1.5, which the old table couldn't price", () => {
    const r = reconcile(dataset, pricesWithoutImageModel);
    const day = r.days.find((d) => d.date === "2026-11-19")!;
    expect(day.billedUsd).toBeCloseTo(0.9894546, 9);
    expect(day.listUsd).toBeCloseTo(0.1416576, 9);
    expect(day.billedUsd - day.listUsd).toBeCloseTo(0.847797, 9);
    expect(day.unpricedModels).toEqual(["gpt-image-1.5-2025-12-16"]);
    expect(day.withinTolerance).toBeNull();
  });

  it("with gpt-image-1.5 in the table, every day matches", () => {
    const r = reconcile(dataset, new Prices(defaultPriceTable));
    expect(r.status).toBe("match");
    expect(r.days.filter((d) => d.withinTolerance === true).map((d) => d.date)).toEqual([...RECONCILED_DAYS, "2026-11-19"]);
  });

  it("month total billed is $1.22377", () => {
    const r = reconcile(dataset, new Prices(defaultPriceTable));
    expect(r.billedTotalUsd).toBeCloseTo(1.22377, 5);
  });

  it("an unpriced gpt-image-1.5 is 69% of spend and goes above the answer", () => {
    const report = audit(dataset, { prices: pricesWithoutImageModel });
    expect(report.coverage.reconciliation.unpricedBilledShare).toBeCloseTo(0.847797 / 1.22376895, 6);
    expect(Math.round(report.coverage.reconciliation.unpricedBilledShare * 100)).toBe(69);
    const alert = report.alerts.find((a) => a.kind === "unpriced");
    expect(alert?.text).toMatch(/^69% of your billed spend/);
    expect(alert?.text).toContain("gpt-image-1.5-2025-12-16");
  });
});

describe("line items name the model, so an unpriced model is set aside and the rest still reconciles", () => {
  const dataset = datasetOf([real(REAL_FILES.openaiActivity), real(REAL_FILES.openaiLineItems)]);

  it("without gpt-image-1.5 in the table, Nov 19 compares on the other models and every day matches", () => {
    const r = reconcile(dataset, pricesWithoutImageModel);
    const day = r.days.find((d) => d.date === "2026-11-19")!;
    expect(day.unpricedModels).toEqual(["gpt-image-1.5-2025-12-16"]);
    expect(day.listUsd).toBeCloseTo(0.1416576, 9);
    expect(day.billedUsd).toBeCloseTo(0.1416576, 9);
    expect(day.withinTolerance).toBe(true);
    expect(r.status).toBe("match");
    expect(r.unpricedBilledUsd).toBeCloseTo(0.847797, 9);
  });

  it("the report says the prices match and names what was set aside", () => {
    const report = audit(dataset, { prices: pricesWithoutImageModel });
    expect(report.coverage.reconciliation.text).toMatch(/^Our prices match your bill/);
    expect(report.coverage.reconciliation.text).toContain("gpt-image-1.5-2025-12-16 was set aside: we can't price it yet.");
    expect(report.alerts.find((a) => a.kind === "unpriced")?.text).toMatch(/^69% of your billed spend .*It's in your spend as billed/);
  });
});

describe("line items: the grouped cost file against the activity file", () => {
  const dataset = datasetOf([real(REAL_FILES.openaiActivity), real(REAL_FILES.openaiLineItems)]);
  const r = reconcile(dataset, new Prices(defaultPriceTable));

  it("all 36 line items match the activity file's token counts exactly", () => {
    expect(r.lineItems).not.toBeNull();
    expect(r.lineItems!.total).toBe(36);
    expect(r.lineItems!.tokenExact).toBe(36);
    expect(r.lineItems!.mismatches).toEqual([]);
  });

  it("image-model rows split as text and image × input, cached input, output", () => {
    const image = dataset.cost.filter((c) => c.model === "gpt-image-1.5-2025-12-16");
    expect(image).toHaveLength(6);
    expect(new Set(image.map((c) => `${c.tokenClass!.modality}:${c.tokenClass!.cache}:${c.tokenClass!.direction}`))).toEqual(
      new Set(["text:none:input", "text:read:input", "text:none:output", "image:none:input", "image:read:input", "image:none:output"]),
    );
  });

  it("the billed-rate table equals list price for every model and class", () => {
    const rates = Object.fromEntries(r.billedRateChecks.map((c) => [`${c.model.replace(/-\d{4}-\d{2}-\d{2}$/, "")} ${c.tokenClass}`, c.billedPerMTok]));
    const expected: Record<string, number> = {
      "gpt-4.1-mini input": 0.4,
      "gpt-4.1-mini output": 1.6,
      "gpt-4o-mini input": 0.15,
      "gpt-4o-mini output": 0.6,
      "gpt-5-mini input": 0.25,
      "gpt-5-mini output": 2,
      "gpt-5.4-mini input": 0.75,
      "gpt-5.4-mini cache reads": 0.075,
      "gpt-5.4-mini output": 4.5,
      "gpt-image-1.5 input": 5,
      "gpt-image-1.5 output": 10,
      "gpt-image-1.5 image input": 8,
      "gpt-image-1.5 image output": 32,
    };
    expect(Object.keys(rates).sort()).toEqual(Object.keys(expected).sort());
    for (const [k, v] of Object.entries(expected)) expect(rates[k]).toBeCloseTo(v, 9);
    expect(r.billedRateChecks.every((c) => c.equalsList === true)).toBe(true);
  });

  it("the starting state is priced at billed rates and equals the bill", () => {
    const report = audit(dataset);
    expect(report.spend.basis).toBe("billed");
    expect(report.spend.monthlyUsd * (31 / 30)).toBeCloseTo(1.22376895, 8);
  });

  it("gpt-image-1.5 is 69% of the month", () => {
    const report = audit(dataset);
    const image = report.spend.byModel.find((m) => m.model === "gpt-image-1.5-2025-12-16")!;
    expect(image.share).toBeCloseTo(0.847797 / 1.22376895, 6);
    expect(Math.round(image.share * 100)).toBe(69);
  });

  it("project names appear only in the line-item file, and are joined by project id", () => {
    expect(datasetOf([real(REAL_FILES.openaiActivity)]).accountNames).toEqual({});
    expect(datasetOf([real(REAL_FILES.openaiCost)]).accountNames).toEqual({});
    expect(dataset.accountNames).toEqual({ proj_anon0001: "Default project", proj_anon0002: "Project B" });
    const report = audit(dataset);
    expect(report.spend.byJob.map((j) => j.label)).toContain("key_anon0004 (Project B)");
  });

  it("the cost file alone reproduces the same month from its line items", () => {
    const { report } = run([real(REAL_FILES.openaiLineItems)]);
    expect(report.spend.monthlyUsd * (31 / 30)).toBeCloseTo(1.22376895, 8);
    expect(report.couldntCheck.map((c) => c.checkId)).toContain("batch");
  });
});

describe("format quirks in the real OpenAI files", () => {
  it("0E-6176 is zero, 16.0 is 16, batch False and tier default are standard", () => {
    const usage = datasetOf([real(REAL_FILES.openaiActivity)]);
    const first = usage.usage.find((f) => f.model === "gpt-5-mini-2025-08-07" && f.date.toString() === "2026-11-07")!;
    expect(first.tokens.find((t) => t.direction === "input" && t.cache === "none" && t.modality === "text")!.count).toBe(16);
    expect(first.requests).toBe(1);
    expect(usage.usage.every((f) => f.serviceTier === "standard")).toBe(true);
    expect(usage.coverage.rejectedRows).toBe(0);

    const cost = datasetOf([real(REAL_FILES.openaiLineItems)]);
    const zero = cost.cost.filter((c) => c.tokenClass?.cache === "read" && c.model === "gpt-5-mini-2025-08-07");
    expect(zero.every((c) => c.amountUsd === 0 && c.quantity === 0)).toBe(true);
  });

  it("dates rows by start_time, so the mixed ISO column doesn't matter", () => {
    const d = datasetOf([real(REAL_FILES.openaiCost)]);
    expect(d.files[0]!.dateFormat).toMatch(/Unix time in seconds/);
    expect(d.cost.map((c) => c.date.toString()).sort()).toEqual([...RECONCILED_DAYS, "2026-11-19"]);
  });

  it("drops user_email and user_id at ingest", () => {
    const d = datasetOf([real(REAL_FILES.openaiActivity), real(REAL_FILES.openaiLineItems)]);
    const text = JSON.stringify([d.usage, d.cost]);
    expect(text).not.toContain("user-anon");
    expect(text).not.toContain("user_email");
  });
});

describe("Anthropic real exports (headers only; values from the API reference)", () => {
  it("a header-only usage export means no usage between the dates in its name", () => {
    const { report, dataset } = run([real(REAL_FILES.anthropicUsage)]);
    expect(dataset.coverage.periodStart).toBe("2026-11-02");
    expect(dataset.coverage.periodEnd).toBe("2026-12-01");
    expect(dataset.coverage.periodSource).toBe("file-name");
    expect(report.status).toBe("no-usage");
    expect(report.answer.sentence).toBe("No API usage between Nov 2 and Dec 1, 2026. There is nothing to audit in this file.");
  });

  it("a header-only cost export is valid too", () => {
    const { report } = run([real(REAL_FILES.anthropicCost)]);
    expect(report.status).toBe("no-usage");
  });

  it("the Claude Code per-person report says which file to upload instead", () => {
    const r = ingest([real(REAL_FILES.claudeCodeTeam)]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.problems[0]!.kind).toBe("not-an-audit-file");
      expect(r.problems[0]!.message).toMatch(/^This is the Claude Code per-person report\. For the audit, upload the API usage export/);
    }
  });

  it("the Claude Code report alongside a usage file becomes a notice, never spend", () => {
    const { report } = run([real(REAL_FILES.claudeCodeTeam), real(REAL_FILES.anthropicUsage)]);
    expect(report.coverage.notices[0]).toMatch(/Claude Code per-person report/);
    expect(report.spend.monthlyUsd).toBe(0);
  });
});

// The engine: dataset in, report out. Pure and synchronous (section 4): no I/O, no clock, no
// randomness, so the same dataset, answers and labels always produce the same report.

import pkg from "../package.json";
import { ALL_ASSUMPTIONS, BATCH_ELIGIBLE_SHARE, RUN_RATE_DIFFERENCE, UNNAMED_JOBS_TO_ASK } from "./checks/assumptions";
import { batchCheck } from "./checks/batch";
import { cachingCheck } from "./checks/caching";
import { changesCheck } from "./checks/changes";
import { isIdLike, meaningfulWords, shortId } from "./checks/names";
import { premiumCheck } from "./checks/premium";
import { smallerModelCheck } from "./checks/smaller-model";
import { successorCheck } from "./checks/successor";
import type { Answer, Check, CheckContext, Finding, JobView } from "./checks/types";
import { combineJob, type JobCombination, type PricedFinding } from "./combine/combine";
import { moveTier } from "./cost/fixes";
import { buildInitialState, type JobId, jobOf, type Slice, sliceDims, stateCost } from "./cost/slices";
import { addDays, compareIso, eachDay, formatPeriod } from "./model/dates";
import type { Capability, Dataset, Provider } from "./model/types";
import { Pricer } from "./pricing/pricer";
import { billedRatesFrom, reconcile, type Reconciliation, UNPRICED_HEADLINE_SHARE } from "./pricing/reconcile";
import { defaultPrices, type Prices } from "./pricing/table";
import { roundRanges, roundTo } from "./report/rounding";
import { type Card, type Question, type Report, ReportSchema } from "./report/schema";
import { cardText, changeText, pct, questionText, range, usd, type WordingContext } from "./report/wording";
import { cls } from "./model/tokens";

export const ENGINE_VERSION: string = pkg.version;

export const CHECKS: readonly Check[] = [batchCheck, premiumCheck, cachingCheck, successorCheck, smallerModelCheck, changesCheck];

export type AuditOptions = {
  /** Answers to questions, by question id. "yes" turns a question into savings. */
  answers?: Record<string, Answer>;
  /** Names for jobs the export shows only as ids, by job id. */
  labels?: Record<string, string>;
  prices?: Prices;
  /** SHA-256 of canonicalFacts(dataset), computed by the caller. */
  inputFingerprint?: string | null;
};

const COULDNT: Record<string, { title: string; how: (d: Dataset) => string }> = {
  "batch:hasServiceTier": {
    title: "Batch pricing",
    how: () =>
      "Needs the service tier and batch flag, which the usage (activity) export has and the cost export doesn't. Upload the usage export too.",
  },
  "batch:names": {
    title: "Batch pricing",
    how: () =>
      "Needs job names or hourly data. Name the keys listed under Questions, or connect your account later for hourly data.",
  },
  "caching:hasRequestCounts": {
    title: "Prompt caching, measured precisely",
    how: () =>
      "Needs request counts, which this export doesn't have (the Anthropic Console export never does). Caching is shown as an opportunity instead; connecting your account adds request counts.",
  },
  "smaller-model:hasRequestCounts": {
    title: "Smaller model",
    how: () =>
      "Needs request counts to tell simple, short requests from long-context or agent work. The Anthropic Console export doesn't have them; connecting your account does.",
  },
  "changes:days": {
    title: "Spikes and new keys",
    how: (d) => `Needs 21 or more days of history; this upload covers ${d.coverage.periodDays}. Upload a longer range (several files are fine).`,
  },
  "all:hasTokenUsage": {
    title: "Batch pricing, caching and model choice",
    how: () => "Need token counts, which a cost export without line items doesn't have. Upload the usage export.",
  },
};

/** Canonical text of the normalized facts, for the input fingerprint. */
export function canonicalFacts(dataset: Dataset): string {
  const usage = dataset.usage.map((f) => ({ ...f, date: f.date.toString() }));
  const cost = dataset.cost.map((f) => ({ ...f, date: f.date.toString() }));
  const sortKey = (x: unknown) => JSON.stringify(x);
  return JSON.stringify({
    usage: usage.map(sortKey).sort(),
    cost: cost.map(sortKey).sort(),
    period: [dataset.coverage.periodStart, dataset.coverage.periodEnd],
  });
}

function canonicalOrder(dataset: Dataset): Dataset {
  const keyed = <T extends { date: { toString(): string } }>(facts: readonly T[]) =>
    facts
      .map((f) => ({ f, k: JSON.stringify({ ...f, date: f.date.toString() }) }))
      .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
      .map((x) => x.f);
  return { ...dataset, usage: keyed(dataset.usage), cost: keyed(dataset.cost) };
}

function priceLine(prices: Prices, model: string, date: string): string | null {
  const input = prices.listPrice(model, cls.input(), date);
  const output = prices.listPrice(model, cls.output(), date);
  if (input === null || output === null) return null;
  return `$${input} in and $${output} out per million tokens`;
}

type JobMeta = { provider: Provider; account: string; apiKey: string | null; workspace: string | null };

function buildJobViews(
  dataset: Dataset,
  init: ReturnType<typeof buildInitialState>,
  pricer: Pricer,
  labels: Readonly<Record<string, string>>,
): JobView[] {
  const meta = new Map<JobId, JobMeta>();
  const premium = new Map<JobId, JobView["premium"]>();
  for (const f of dataset.usage) {
    const job = jobOf(f);
    if (!meta.has(job)) meta.set(job, { provider: f.provider, account: f.account, apiKey: f.apiKey, workspace: f.workspace });
    const p = premium.get(job) ?? { priority: 0, fast: 0, longContext: 0 };
    const n = f.tokens.reduce((s, t) => s + t.count, 0);
    if (f.serviceTier === "priority" || f.serviceTier === "priority_on_demand") p.priority += n;
    if (f.speed === "fast") p.fast += n;
    if (f.contextWindow === "200k-1M") p.longContext += n;
    premium.set(job, p);
  }
  const slicesByJob = new Map<JobId, Slice[]>();
  for (const s of init.state) slicesByJob.set(s.job, [...(slicesByJob.get(s.job) ?? []), s]);
  const { periodStart, periodEnd, periodDays } = dataset.coverage;

  return [...meta.entries()]
    .sort(([a], [b]) => compareIso(a, b))
    .map(([id, m]) => {
      const accountName = dataset.accountNames[m.account] ?? null;
      const given = labels[id]?.trim();
      let label: string;
      let named = true;
      if (given) label = given;
      else if (m.apiKey && !isIdLike(m.apiKey)) label = m.apiKey;
      else if (!m.apiKey && m.workspace) label = m.workspace;
      else if (m.apiKey) {
        named = false;
        label = `${shortId(m.apiKey)}${accountName ? ` (${accountName})` : ""}`;
      } else {
        named = false;
        label = m.provider === "anthropic" ? "Console and Workbench (no API key)" : (accountName ?? shortId(m.account));
      }
      const words = [
        ...(named ? meaningfulWords(label) : []),
        ...(m.apiKey && m.workspace && !isIdLike(m.workspace) ? meaningfulWords(m.workspace) : []),
        ...(accountName ? meaningfulWords(accountName) : []),
      ];
      const slices = slicesByJob.get(id) ?? [];
      const daily = init.dailyCost.get(id) ?? new Map<string, number>();
      let runRate: number | null = null;
      if (periodStart && periodEnd && periodDays >= 7) {
        const from = addDays(periodEnd, -6);
        let last7 = 0;
        for (const d of eachDay(from, periodEnd)) last7 += daily.get(d) ?? 0;
        runRate = (last7 / 7) * 30;
      }
      return {
        id,
        provider: m.provider,
        account: m.account,
        accountName,
        apiKey: m.apiKey,
        workspace: m.workspace,
        label,
        named,
        words,
        slices,
        monthlyUsd: stateCost(slices, pricer),
        runRateMonthlyUsd: runRate,
        dailyTokens: init.dailyTokens.get(id) ?? new Map(),
        dailyCost: daily,
        hourlyTokens: init.hourlyTokens.get(id) ?? null,
        requests: init.requests.get(id) ?? null,
        dailyInputPerRequest: init.dailyInputPerRequest.get(id) ?? null,
        premium: premium.get(id) ?? { priority: 0, fast: 0, longContext: 0 },
      };
    });
}

function reconciliationText(r: Reconciliation, provider: Provider | null): string {
  switch (r.status) {
    case "no-billed-data":
      return "No cost file was uploaded, so these dollars are at list price and weren't checked against your bill. Upload the cost export alongside the usage export to check them.";
    case "nothing-to-compare":
      return "The cost file couldn't be compared with usage: there were no days where both had priced usage.";
    case "match": {
      const n = r.days.filter((d) => d.withinTolerance === true).length;
      if (n === 0) {
        const checks = r.billedRateChecks.length;
        return `Our prices match your bill: the rate you paid equals our list price for all ${checks} model and token-class pairs in the cost file.`;
      }
      const lines = r.lineItems ? ` All ${r.lineItems.tokenExact} of ${r.lineItems.total} billed line items match the usage file token for token.` : "";
      const setAside = [...new Set(r.days.filter((d) => d.withinTolerance !== null).flatMap((d) => d.unpricedModels))].sort();
      const aside = setAside.length > 0 ? ` ${setAside.join(", ")} ${setAside.length === 1 ? "was" : "were"} set aside: we can't price ${setAside.length === 1 ? "it" : "them"} yet.` : "";
      return `Our prices match your bill: usage at list price equals billed cost within 0.5% (or $0.01 a day) on ${
        n === 1 ? "the one day" : `all ${n} days`
      } we could compare.${lines}${aside}`;
    }
    case "steady-ratio":
      return provider === "anthropic" && r.workspaceFilterWarning
        ? `Billed cost is a steady ${pct(r.ratio ?? 1)} of usage at list price. This cost file may be filtered to one workspace (the export doesn't say), so the gap isn't treated as a discount.`
        : `Your bill is a steady ${pct(r.ratio ?? 1)} of list price, likely a negotiated discount. Every saving below is scaled by it.`;
    case "uneven":
      return `Billed cost differs from list price unevenly, so something isn't modeled (a missing tier or a price change). Findings on ${
        r.flaggedModels.join(", ") || "the affected models"
      } are capped at "Estimate".`;
  }
}

/** Everything the report is built from. Exposed for tests of the cost model and combining. */
export type Analysis = ReturnType<typeof analyze>;

/** Prices the dataset, runs every check, and combines the findings per job. */
export function analyze(input: Dataset, opts: AuditOptions = {}) {
  // Facts are processed in a canonical order, so floating-point sums (and the report) don't
  // depend on the order rows arrived in.
  const dataset = canonicalOrder(input);
  const prices = opts.prices ?? defaultPrices;
  const answers = opts.answers ?? {};
  const labels = opts.labels ?? {};
  const recon = reconcile(dataset, prices);
  const billed = billedRatesFrom(dataset);
  const discount = recon.status === "steady-ratio" && !recon.workspaceFilterWarning && recon.ratio ? recon.ratio : 1;
  const pricer = new Pricer(prices, billed.rates, discount);
  const init = buildInitialState(dataset, pricer);
  const caps = new Set<Capability>(dataset.capabilities);
  const { periodStart, periodEnd, periodDays } = dataset.coverage;
  const jobs = buildJobViews(dataset, init, pricer, labels);
  const jobById = new Map(jobs.map((j) => [j.id, j]));

  const ctx: CheckContext = {
    pricer,
    capabilities: caps,
    answers,
    periodStart: periodStart ?? "1970-01-01",
    periodEnd: periodEnd ?? "1970-01-01",
    periodDays,
    flaggedModels: new Set(recon.flaggedModels),
  };

  // ---- Checks, gated by capabilities (4.5).
  const couldnt = new Set<string>();
  const findings: Finding[] = [];
  const hasTokens = caps.has("hasTokenUsage");
  if (!hasTokens && dataset.cost.length > 0) couldnt.add("all:hasTokenUsage");
  for (const check of CHECKS) {
    if (!hasTokens) break;
    const missing = check.requires.filter((c) => !caps.has(c));
    if (missing.length > 0) {
      for (const c of missing) if (COULDNT[`${check.id}:${c}`]) couldnt.add(`${check.id}:${c}`);
      continue;
    }
    if (check.id === "changes" && periodDays < 21) {
      couldnt.add("changes:days");
      continue;
    }
    for (const job of jobs) {
      // Batch can run on a job with a name (from the customer, or a workspace or project name)
      // even when the export's keys are ids.
      if (check.requiresAny && !check.requiresAny.some((c) => caps.has(c))) {
        if (check.id !== "batch" || (!job.named && job.words.length === 0)) continue;
      }
      findings.push(...check.run(job, ctx));
    }
    if (check.id === "batch" && !caps.has("hasKeyNames") && !caps.has("hasHourly")) couldnt.add("batch:names");
  }
  if (hasTokens && !caps.has("hasRequestCounts")) couldnt.add("caching:hasRequestCounts");

  // One model change per model: a smaller model and a newer one can't both take the same
  // traffic. The smaller model wins, as in the prototype (DECISIONS.md).
  const smaller = new Set(findings.filter((f) => f.checkId === "smaller-model").map((f) => `${f.job}|${f.model}`));
  for (let i = findings.length - 1; i >= 0; i--) {
    const f = findings[i]!;
    if (f.checkId === "successor" && smaller.has(`${f.job}|${f.model}`)) findings.splice(i, 1);
  }

  // ---- Jobs with no names: ask the customer to name the biggest ones (7.3).
  if (hasTokens && caps.has("hasServiceTier") && !caps.has("hasKeyNames") && !caps.has("hasHourly")) {
    const unnamed = jobs
      .filter((j) => !j.named && j.words.length === 0 && j.slices.some((s) => s.serviceTier === "standard"))
      .sort((a, b) => b.monthlyUsd - a.monthlyUsd || compareIso(a.id, b.id))
      .slice(0, UNNAMED_JOBS_TO_ASK.value);
    for (const j of unnamed) {
      findings.push({
        id: `name:${j.id}`,
        checkId: "name-job",
        kind: "question",
        stage: "pricing-option",
        job: j.id,
        model: null,
        fix: (state, scenario) =>
          moveTier(pricer, state, (s) => s.job === j.id && s.serviceTier === "standard", "batch", BATCH_ELIGIBLE_SHARE.value[scenario === "low" ? 0 : 1]),
        evidence: [{ metric: "monthlyUsd", value: j.monthlyUsd }],
        assumptions: [UNNAMED_JOBS_TO_ASK.id, BATCH_ELIGIBLE_SHARE.id],
        confidence: "Estimate",
        risk: "Low risk",
      });
    }
  }

  // ---- Combine per job (7.4).
  const combos: JobCombination[] = jobs.map((j) =>
    combineJob(
      j.id,
      j.slices,
      findings.filter((f) => f.job === j.id),
      pricer,
    ),
  );

  return { prices, answers, labels, recon, billed, pricer, init, caps, jobs, jobById, findings, combos, couldnt };
}

/** Runs every check on a dataset and builds the report. */
export function audit(dataset: Dataset, opts: AuditOptions = {}): Report {
  const { prices, answers, labels, recon, billed, pricer, init, jobs, jobById, findings, combos, couldnt, caps } = analyze(dataset, opts);
  const { periodStart, periodEnd, periodDays } = dataset.coverage;
  const hasTokens = caps.has("hasTokenUsage");
  const date = periodEnd ?? "9999-12-31";
  const wording = (f: Finding): WordingContext => {
    const job = jobById.get(f.job)!;
    const model = f.model ? prices.model(f.model) : null;
    const target = f.target ? prices.model(f.target) : null;
    return {
      label: job.label,
      provider: job.provider,
      modelName: model?.name ?? f.model,
      modelId: model?.id ?? f.model,
      targetName: target?.name ?? f.target ?? null,
      targetId: target?.id ?? f.target ?? null,
      modelPrices: f.model ? priceLine(prices, f.model, date) : null,
      targetPrices: f.target ? priceLine(prices, f.target, date) : null,
      periodDays,
    };
  };

  const toCards = (priced: { p: PricedFinding; kind: "savings" | "opportunity" }[], titles: Map<string, string>): Card[] => {
    // A card's range is the smaller and larger of its two scenario values. They can cross: an
    // opportunity priced after the cautious savings has more left to save (DECISIONS.md).
    const { lows, highs } = roundRanges(priced.map(({ p }) => [Math.min(p.low, p.high), Math.max(p.low, p.high)]));
    return priced.map(({ p, kind }, i) => {
      const w = wording(p.finding);
      const text = cardText(p.finding, w);
      return {
        id: p.finding.id,
        checkId: p.finding.checkId,
        kind,
        jobId: p.finding.job,
        jobLabel: w.label,
        model: w.modelId,
        modelName: w.modelName,
        target: w.targetId,
        targetName: w.targetName,
        lowUsd: lows[i]!,
        highUsd: highs[i]!,
        rawLowUsd: Math.min(p.low, p.high),
        rawHighUsd: Math.max(p.low, p.high),
        confidence: p.finding.confidence,
        risk: p.finding.risk,
        title: text.title,
        plain: text.plain,
        evidenceText: text.evidenceText,
        evidence: p.finding.evidence,
        steps: text.steps,
        prompt: text.prompt,
        pricedAfter: p.pricedAfter ? (titles.get(p.pricedAfter) ?? null) : null,
        assumptions: p.finding.assumptions,
      };
    });
  };

  const allPriced = combos.flatMap((c) => [...c.savings, ...c.opportunities]);
  const titles = new Map(allPriced.map((p) => [p.finding.id, cardText(p.finding, wording(p.finding)).title]));
  const byValue = (a: Card, b: Card) => b.lowUsd - a.lowUsd || b.highUsd - a.highUsd || compareIso(a.id, b.id);
  const savings = toCards(
    combos.flatMap((c) => c.savings.map((p) => ({ p, kind: "savings" as const }))),
    titles,
  ).sort(byValue);
  const opportunities = toCards(
    combos.flatMap((c) => c.opportunities.map((p) => ({ p, kind: "opportunity" as const }))),
    titles,
  ).sort(byValue);

  const questions: Question[] = [];
  for (const c of combos) {
    const items: { f: Finding; low: number | null; high: number | null }[] = [
      ...c.questions.map((q) => ({ f: q.finding, low: roundTo(q.low), high: roundTo(q.high) })),
      ...c.questionsWithoutDollars.map((f) => ({ f, low: null, high: null })),
    ];
    for (const { f, low, high } of items) {
      const job = jobById.get(f.job)!;
      const worth = low !== null && high !== null && high > 0 ? range(low, high) : null;
      const text = questionText(f, job.label, f.checkId === "name-job" && high !== null ? usd(high) : worth);
      questions.push({
        id: f.id,
        checkId: f.checkId,
        answerType: f.checkId === "name-job" ? "name" : "yes-no",
        jobId: f.job,
        jobLabel: job.label,
        question: text.question,
        detail: text.detail,
        lowUsd: low,
        highUsd: high,
        answer: answers[f.id] ?? null,
        evidence: f.evidence,
        assumptions: f.assumptions,
      });
    }
  }
  questions.sort((a, b) => (b.highUsd ?? -1) - (a.highUsd ?? -1) || compareIso(a.id, b.id));

  const changes = findings
    .filter((f) => f.kind === "change")
    .map((f) => ({
      id: f.id,
      jobId: f.job,
      jobLabel: jobById.get(f.job)!.label,
      text: changeText(f, jobById.get(f.job)!.label),
      monthlyUsd: roundTo(f.changeUsd ?? 0),
    }));

  // ---- Assumptions used by any card or question (7.2).
  const usedBy = new Map<string, string[]>();
  for (const item of [...savings, ...opportunities, ...questions]) {
    for (const a of item.assumptions) usedBy.set(a, [...(usedBy.get(a) ?? []), item.id]);
  }
  const assumptions = ALL_ASSUMPTIONS.filter((a) => usedBy.has(a.id)).map((a) => ({
    id: a.id,
    value: Array.isArray(a.value) ? a.value.join(", ") : String(a.value),
    source: a.source,
    reason: a.reason,
    usedBy: usedBy.get(a.id)!,
  }));

  // ---- Spend.
  let billedClasses = 0;
  let listClasses = 0;
  for (const s of init.state) {
    for (const t of s.tokens) {
      if (t.count === 0) continue;
      const p = pricer.unit(sliceDims(s), t);
      if (p.ok && p.basis === "billed") billedClasses++;
      else if (p.ok) listClasses++;
    }
  }
  const monthlyUsd = jobs.reduce((s, j) => s + j.monthlyUsd, 0);
  const byModelMap = new Map<string, number>();
  for (const s of init.state) byModelMap.set(s.model, (byModelMap.get(s.model) ?? 0) + stateCost([s], pricer));
  const runRates = jobs.map((j) => j.runRateMonthlyUsd);
  const totalRunRate = runRates.every((r) => r !== null) && jobs.length > 0 ? runRates.reduce((s: number, r) => s + (r ?? 0), 0) : null;

  // ---- Coverage and alerts.
  const totalTokens = dataset.usage.reduce((s, f) => s + f.tokens.reduce((m, t) => m + t.count, 0), 0);
  const unpriced = init.unpriced.map((u) => ({
    model: u.model,
    name: prices.name(u.model),
    reason: u.reason,
    tokens: u.tokens,
    tokenShare: totalTokens > 0 ? u.tokens / totalTokens : 0,
    searches: u.searches,
  }));
  const alerts: Report["alerts"] = [];
  const unpricedTokens = unpriced.reduce((s, u) => s + u.tokens, 0);
  const hasBilled = recon.status !== "no-billed-data";
  const unpricedShare = hasBilled ? recon.unpricedBilledShare : totalTokens > 0 ? unpricedTokens / totalTokens : 0;
  const unpricedNames = [...new Set([...recon.unpricedModels, ...unpriced.filter((u) => u.tokens > 0).map((u) => u.model)])].map((m) => prices.name(m));
  if (unpricedShare > UNPRICED_HEADLINE_SHARE) {
    alerts.push({
      kind: "unpriced",
      text: hasBilled
        ? `${pct(unpricedShare)} of your billed spend is on usage we can't price yet (${unpricedNames.join(", ")}). It's in your spend as billed, but we can't check its prices, and no savings on it are counted.`
        : `${pct(unpricedShare)} of your tokens are on usage we can't price yet (${unpricedNames.join(", ")}). It isn't in the spend total, and no savings on it are counted.`,
    });
  }
  if (recon.workspaceFilterWarning) {
    alerts.push({ kind: "workspace-filter", text: "This cost file may be filtered to one workspace. Billed cost is a steady fraction of usage, so the gap isn't treated as a discount." });
  }
  if (recon.status === "uneven") alerts.push({ kind: "reconciliation", text: reconciliationText(recon, dataset.providers[0] ?? null) });
  if (dataset.coverage.missingDays.length > 0) {
    alerts.push({
      kind: "coverage",
      text: `${dataset.coverage.missingDays.length} days inside the period aren't covered by any uploaded file (${dataset.coverage.missingDays[0]} to ${
        dataset.coverage.missingDays[dataset.coverage.missingDays.length - 1]
      }). Monthly figures treat them as days with no usage.`,
    });
  }
  if (dataset.coverage.rejectedRows > 0) {
    const reasons = Object.entries(dataset.coverage.rejected)
      .map(([r, n]) => `${n} ${r.replace(/-/g, " ")}`)
      .join(", ");
    alerts.push({ kind: "coverage", text: `${dataset.coverage.rejectedRows} rows couldn't be read (${reasons}) and aren't counted.` });
  }
  for (const f of dataset.files) for (const w of f.warnings) alerts.push({ kind: "coverage", text: w });
  if (dataset.mappingConfirmed) alerts.push({ kind: "notice", text: "Column mapping confirmed by you." });
  for (const n of dataset.notices) alerts.push({ kind: "notice", text: n });
  for (const n of billed.notes) alerts.push({ kind: "notice", text: n });

  // ---- The answer (7.1).
  const savingsLow = savings.reduce((s, c) => s + c.lowUsd, 0);
  const savingsHigh = savings.reduce((s, c) => s + c.highUsd, 0);
  const oppLow = opportunities.reduce((s, c) => s + c.lowUsd, 0);
  const oppHigh = opportunities.reduce((s, c) => s + c.highUsd, 0);
  const periodLabel = periodStart && periodEnd ? formatPeriod(periodStart, periodEnd) : "the period in the file";
  const between = periodStart && periodEnd ? `between ${formatPeriod(periodStart, periodEnd, "and")}` : "in this file";
  let status: Report["status"] = "ok";
  let lead: string;
  let rest: string;
  if (!hasTokens && dataset.cost.length === 0) {
    status = "no-usage";
    lead = "No API usage";
    rest = `${between}. There is nothing to audit in this file.`;
  } else if (!hasTokens) {
    status = "cost-only";
    lead = `${usd(recon.billedTotalUsd)} billed`;
    rest = `${between}. Finding avoidable spend needs token counts: upload the usage export too.`;
  } else if (savingsLow > 0) {
    lead = `At least ${usd(savingsLow)} a month`;
    rest = `is avoidable without changing how your product behaves.${oppHigh > 0 ? ` Another ${range(oppLow, oppHigh)} is worth testing.` : ""}`;
  } else if (oppHigh > 0) {
    lead = "Nothing we can count yet";
    rest = `is avoidable without changing how your product behaves. ${range(oppLow, oppHigh)} a month is worth testing.`;
  } else {
    lead = "No avoidable spend";
    rest = "that we can stand behind showed up in this file. The checks we ran, and the ones we couldn't, are listed below.";
  }
  const pendingQuestions = questions.filter((q) => q.highUsd !== null && q.answer !== "no");
  if (status === "ok" && pendingQuestions.length > 0) {
    rest += ` ${pendingQuestions.length === 1 ? "One question" : `${pendingQuestions.length} questions`} below could add to it.`;
  }

  const report: Report = {
    schemaVersion: "2.0",
    engineVersion: ENGINE_VERSION,
    priceTableVersion: prices.version,
    inputFingerprint: opts.inputFingerprint ?? null,
    answers: { ...answers },
    labels: { ...labels },
    status,
    providers: dataset.providers,
    period: { start: periodStart, end: periodEnd, days: periodDays, source: dataset.coverage.periodSource, label: periodLabel },
    answer: {
      savingsUsd: savingsLow,
      savingsHighUsd: savingsHigh,
      opportunitiesLowUsd: oppLow,
      opportunitiesHighUsd: oppHigh,
      sentence: `${lead} ${rest}`,
      lead,
      rest,
    },
    alerts,
    spend: {
      monthlyUsd,
      runRateMonthlyUsd: totalRunRate,
      basis: billedClasses + listClasses === 0 ? "none" : listClasses === 0 ? "billed" : billedClasses === 0 ? "list" : "mixed",
      jobs: jobs.filter((j) => j.slices.length > 0).length,
      byModel: [...byModelMap.entries()]
        .map(([model, v]) => ({ model, name: prices.name(model), monthlyUsd: v, share: monthlyUsd > 0 ? v / monthlyUsd : 0 }))
        .sort((a, b) => b.monthlyUsd - a.monthlyUsd || compareIso(a.model, b.model)),
      byJob: jobs
        .filter((j) => j.slices.length > 0)
        .map((j) => ({
          jobId: j.id,
          label: j.label,
          monthlyUsd: j.monthlyUsd,
          runRateMonthlyUsd: j.runRateMonthlyUsd,
          showRunRate:
            j.runRateMonthlyUsd !== null && j.monthlyUsd > 0 && Math.abs(j.runRateMonthlyUsd - j.monthlyUsd) / j.monthlyUsd > RUN_RATE_DIFFERENCE.value,
        }))
        .sort((a, b) => b.monthlyUsd - a.monthlyUsd || compareIso(a.jobId, b.jobId)),
    },
    savings,
    opportunities,
    questions,
    changes,
    couldntCheck: [...couldnt].sort().map((key) => {
      const c = COULDNT[key]!;
      const [checkId, need] = key.split(":") as [string, string];
      return { checkId, title: c.title, needs: [need], how: c.how(dataset) };
    }),
    assumptions,
    coverage: {
      files: dataset.files.map((f) => ({
        name: f.name,
        format: f.format,
        label: f.format,
        rows: f.rows,
        coverageRows: f.coverageRows,
        rejected: { ...f.rejected } as Record<string, number>,
        periodStart: f.periodStart,
        periodEnd: f.periodEnd,
        periodSource: f.periodSource,
        encoding: f.encoding,
        delimiter: f.delimiter,
        dateFormat: f.dateFormat,
        costGrain: f.costGrain,
        mappingConfirmed: f.mappingConfirmed,
        warnings: f.warnings,
      })),
      rows: dataset.coverage.rows,
      rejected: { ...dataset.coverage.rejected } as Record<string, number>,
      rejectedRows: dataset.coverage.rejectedRows,
      missingDays: dataset.coverage.missingDays,
      duplicateDayRows: dataset.coverage.duplicateDayRows,
      unpriced,
      reconciliation: {
        status: recon.status,
        text: reconciliationText(recon, dataset.providers[0] ?? null),
        grain: recon.grain,
        ratio: recon.ratio,
        billedTotalUsd: recon.billedTotalUsd,
        lineItems: recon.lineItems
          ? { total: recon.lineItems.total, tokenExact: recon.lineItems.tokenExact, dollarsWithinTolerance: recon.lineItems.dollarsWithinTolerance }
          : null,
        days: recon.days,
        nonTokenCosts: recon.nonTokenCosts,
        billedWithoutUsage: recon.billedWithoutUsage,
        billedRateChecks: recon.billedRateChecks.map((c) => ({
          model: c.model,
          tokenClass: c.tokenClass,
          tier: c.tier,
          billedPerMTok: c.billedPerMTok,
          listPerMTok: c.listPerMTok,
          equalsList: c.equalsList,
        })),
        flaggedModels: recon.flaggedModels,
        priorityExcludedTokens: recon.priorityExcludedTokens,
        unpricedBilledShare: recon.unpricedBilledShare,
      },
      mappingConfirmed: dataset.mappingConfirmed,
      notices: dataset.notices,
    },
  };

  const checked = ReportSchema.safeParse(report);
  if (!checked.success) throw new Error(`The engine produced a report that breaks its own contract: ${checked.error.message}`);
  return report;
}

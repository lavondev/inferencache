// 7.4 Combining fixes. Inside a job, fixes are applied in stage order (pricing option →
// caching → model), each priced on what the previous ones leave. Savings are applied before
// opportunities, so an opportunity's dollars are always measured after the counted savings.
// Invariant: the sum of what each card saves equals the starting cost minus the cost after
// every fix, in each scenario. The total doesn't depend on the order; only the split does.

import type { Scenario } from "../cost/fixes";
import { type CostState, stateCost } from "../cost/slices";
import { MIN_CARD_USD } from "../checks/assumptions";
import { type Finding, STAGE_ORDER } from "../checks/types";
import type { Pricer } from "../pricing/pricer";

export type PricedFinding = {
  finding: Finding;
  /** Monthly USD saved in each scenario, before rounding. */
  low: number;
  high: number;
  /** The finding priced just before this one in the same job, if any. */
  pricedAfter: string | null;
};

export type JobCombination = {
  job: string;
  startUsd: number;
  savings: PricedFinding[];
  opportunities: PricedFinding[];
  /** Priced one at a time on the state after savings; not counted. */
  questions: PricedFinding[];
  questionsWithoutDollars: Finding[];
  afterSavings: { low: number; high: number };
  final: { low: number; high: number };
  dropped: { finding: Finding; reason: "below-minimum" | "increases-cost" }[];
};

const SCENARIOS: Scenario[] = ["low", "high"];

export function stageSort(findings: readonly Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** Applies fixes in order and returns what each saves in each scenario. */
export function applyInOrder(
  start: CostState,
  fixes: readonly Finding[],
  pricer: Pricer,
): { values: { low: number; high: number }[]; end: Record<Scenario, CostState> } {
  const values = fixes.map(() => ({ low: 0, high: 0 }));
  const end = { low: start, high: start };
  for (const scenario of SCENARIOS) {
    let state = start;
    fixes.forEach((f, i) => {
      if (!f.fix) return;
      const before = stateCost(state, pricer);
      state = f.fix(state, scenario);
      values[i]![scenario] = before - stateCost(state, pricer);
    });
    end[scenario] = state;
  }
  return { values, end };
}

/** Combines one job's findings. `start` is the job's slices from the starting state. */
export function combineJob(job: string, start: CostState, findings: readonly Finding[], pricer: Pricer): JobCombination {
  const startUsd = stateCost(start, pricer);
  const dropped: JobCombination["dropped"] = [];
  let savingsList = stageSort(findings.filter((f) => f.kind === "savings" && f.fix));
  let oppList = stageSort(findings.filter((f) => f.kind === "opportunity" && f.fix));

  // Price, drop fixes that would raise cost or are too small to show, and price again so each
  // kept fix is measured on what the earlier kept fixes leave. Repeat until nothing changes.
  for (let round = 0; round < 50; round++) {
    const sv = applyInOrder(start, savingsList, pricer);
    const oL = applyInOrder(sv.end.low, oppList, pricer);
    const oH = applyInOrder(sv.end.high, oppList, pricer);
    const all = [
      ...savingsList.map((finding, i) => ({ finding, low: sv.values[i]!.low, high: sv.values[i]!.high })),
      ...oppList.map((finding, i) => ({ finding, low: oL.values[i]!.low, high: oH.values[i]!.high })),
    ];
    const bad = all.find((p) => p.low < -1e-9 || p.high < -1e-9 || Math.max(p.low, p.high) < MIN_CARD_USD.value);
    if (!bad) break;
    dropped.push({ finding: bad.finding, reason: bad.low < -1e-9 || bad.high < -1e-9 ? "increases-cost" : "below-minimum" });
    savingsList = savingsList.filter((f) => f !== bad.finding);
    oppList = oppList.filter((f) => f !== bad.finding);
  }


  const sv = applyInOrder(start, savingsList, pricer);
  const s = {
    end: sv.end,
    priced: savingsList.map((finding, i) => ({
      finding,
      low: sv.values[i]!.low,
      high: sv.values[i]!.high,
      pricedAfter: i > 0 ? savingsList[i - 1]!.id : null,
    })),
  };
  const lastSaving = savingsList.length > 0 ? savingsList[savingsList.length - 1]!.id : null;
  // Opportunities start from each scenario's state after savings.
  const oppLow = applyInOrder(s.end.low, oppList, pricer);
  const oppHigh = applyInOrder(s.end.high, oppList, pricer);
  const opportunities = oppList.map((finding, i) => ({
    finding,
    low: oppLow.values[i]!.low,
    high: oppHigh.values[i]!.high,
    pricedAfter: i > 0 ? oppList[i - 1]!.id : lastSaving,
  }));

  const questions: PricedFinding[] = [];
  const questionsWithoutDollars: Finding[] = [];
  for (const q of findings.filter((f) => f.kind === "question")) {
    if (!q.fix) {
      questionsWithoutDollars.push(q);
      continue;
    }
    const low = stateCost(s.end.low, pricer) - stateCost(q.fix(s.end.low, "low"), pricer);
    const high = stateCost(s.end.high, pricer) - stateCost(q.fix(s.end.high, "high"), pricer);
    if (Math.max(low, high) < MIN_CARD_USD.value || low < -1e-9 || high < -1e-9) questionsWithoutDollars.push(q);
    else questions.push({ finding: q, low, high, pricedAfter: lastSaving });
  }

  return {
    job,
    startUsd,
    savings: s.priced,
    opportunities,
    questions,
    questionsWithoutDollars,
    afterSavings: { low: stateCost(s.end.low, pricer), high: stateCost(s.end.high, pricer) },
    final: { low: stateCost(oppLow.end.low, pricer), high: stateCost(oppHigh.end.high, pricer) },
    dropped,
  };
}

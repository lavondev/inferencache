// Spikes and new keys (section 7.3). Needs 21 or more days. A change is never counted as waste.

import { addDays, compareIso, eachDay } from "../model/dates";
import { CHANGE_MIN_DAYS, CHANGE_MIN_MONTHLY_USD, CHANGE_SPIKE_RATIO } from "./assumptions";
import type { Check, Finding } from "./types";

/** Spikes and new keys: a change, using the last week's run rate against the earlier average. */
export const changesCheck: Check = {
  id: "changes",
  requires: ["hasTokenUsage"],
  stage: "pricing-option",
  run(job, ctx) {
    if (ctx.periodDays < CHANGE_MIN_DAYS.value) return [];
    const lastWeekStart = addDays(ctx.periodEnd, -6);
    let recent = 0;
    let before = 0;
    for (const d of eachDay(ctx.periodStart, ctx.periodEnd)) {
      const usd = job.dailyCost.get(d) ?? 0;
      if (compareIso(d, lastWeekStart) >= 0) recent += usd;
      else before += usd;
    }
    const recentDaily = recent / 7;
    const beforeDaily = before / (ctx.periodDays - 7);
    const extra = (recentDaily - beforeDaily) * 30;
    const out: Finding[] = [];
    const base = {
      checkId: "changes",
      kind: "change" as const,
      stage: "pricing-option" as const,
      job: job.id,
      model: null,
      fix: null,
      assumptions: [CHANGE_MIN_DAYS.id, CHANGE_SPIKE_RATIO.id, CHANGE_MIN_MONTHLY_USD.id],
      confidence: "Sure" as const,
      risk: "Low risk" as const,
    };
    if (beforeDaily === 0 && recentDaily * 30 >= CHANGE_MIN_MONTHLY_USD.value) {
      out.push({
        ...base,
        id: `changes:new:${job.id}`,
        evidence: [
          { metric: "change", value: "new" },
          { metric: "runRateMonthlyUsd", value: recentDaily * 30 },
        ],
        changeUsd: recentDaily * 30,
      });
    } else if (beforeDaily > 0 && recentDaily / beforeDaily >= CHANGE_SPIKE_RATIO.value && extra >= CHANGE_MIN_MONTHLY_USD.value) {
      out.push({
        ...base,
        id: `changes:rising:${job.id}`,
        evidence: [
          { metric: "change", value: "rising" },
          { metric: "ratio", value: recentDaily / beforeDaily },
          { metric: "extraMonthlyUsd", value: extra },
        ],
        changeUsd: extra,
      });
    }
    return out;
  },
};

// Batch pricing (section 7.3). Needs key names or hourly data, and the service tier.
//
// - Name and shape agree: savings, rated "Likely".
// - Name only, a name with interactive words in it, or shape only: a question ("Can X wait?").
// - Already on batch: only the slices still on the standard tier are counted.
// - The customer's answer decides: "yes" makes it savings, "no" drops it.

import { eachDay, isWeekend } from "../model/dates";
import { moveTier } from "../cost/fixes";
import {
  ACTIVE_DAY_SHARE,
  BACKGROUND_WORDS,
  BATCH_ELIGIBLE_SHARE,
  INTERACTIVE_WORDS,
  NIGHT_SHARE_MIN,
  WEEKEND_STEADY_RATIO,
} from "./assumptions";
import { nameSignal } from "./names";
import type { Check, CheckContext, Evidence, Finding, JobView } from "./types";

export type Shape = {
  agrees: boolean;
  weekendRatio: number | null;
  activeDayShare: number;
  nightShare: number | null;
};

/** The shape signal. Daily data can show only the weekday and weekend pattern (4.3). */
export function shapeSignal(job: JobView, ctx: CheckContext): Shape {
  const days = eachDay(ctx.periodStart, ctx.periodEnd);
  let weekend = 0;
  let weekendDays = 0;
  let weekday = 0;
  let weekdayDays = 0;
  let active = 0;
  for (const d of days) {
    const n = job.dailyTokens.get(d) ?? 0;
    if (n > 0) active++;
    if (isWeekend(d)) {
      weekend += n;
      weekendDays++;
    } else {
      weekday += n;
      weekdayDays++;
    }
  }
  const weekendRatio = weekendDays >= 2 && weekdayDays >= 5 && weekday > 0 ? weekend / weekendDays / (weekday / weekdayDays) : null;
  const activeDayShare = days.length > 0 ? active / days.length : 0;
  let nightShare: number | null = null;
  if (job.hourlyTokens) {
    let night = 0;
    let all = 0;
    for (const [h, n] of job.hourlyTokens) {
      all += n;
      if (h < 6) night += n;
    }
    nightShare = all > 0 ? night / all : null;
  }
  const steady = weekendRatio !== null && weekendRatio >= WEEKEND_STEADY_RATIO.value && activeDayShare >= ACTIVE_DAY_SHARE.value;
  const nightly = nightShare !== null && nightShare >= NIGHT_SHARE_MIN.value;
  return { agrees: steady || nightly, weekendRatio, activeDayShare, nightShare };
}

export const batchCheck: Check = {
  id: "batch",
  requires: ["hasServiceTier", "hasTokenUsage"],
  requiresAny: ["hasKeyNames", "hasHourly"],
  stage: "pricing-option",
  run(job: JobView, ctx: CheckContext): Finding[] {
    const standard = job.slices.filter((s) => s.serviceTier === "standard");
    if (standard.length === 0) return [];
    const id = `batch:${job.id}`;
    const answer = ctx.answers[id];
    if (answer === "no") return [];

    const signal = nameSignal(job.words);
    const shape = shapeSignal(job, ctx);
    const onBatch = job.slices.filter((s) => s.serviceTier === "batch").reduce((n, s) => n + s.tokens.reduce((m, t) => m + t.count, 0), 0);
    const onStandard = standard.reduce((n, s) => n + s.tokens.reduce((m, t) => m + t.count, 0), 0);

    let kind: Finding["kind"] | null = null;
    if (answer === "yes") kind = "savings";
    else if (signal.background.length > 0 && signal.interactive.length === 0 && shape.agrees) kind = "savings";
    // Name only, mixed words, or shape only (a steady job with a neutral name): ask.
    else if (signal.background.length > 0 || (shape.agrees && signal.interactive.length === 0)) kind = "question";
    if (!kind) return [];

    const evidence: Evidence[] = [
      { metric: "name", value: job.label },
      { metric: "backgroundWords", value: signal.background.join(", ") },
      { metric: "interactiveWords", value: signal.interactive.join(", ") },
      { metric: "weekendRatio", value: shape.weekendRatio },
      { metric: "activeDayShare", value: shape.activeDayShare },
      { metric: "nightShare", value: shape.nightShare },
      { metric: "batchTokenShare", value: onBatch + onStandard > 0 ? onBatch / (onBatch + onStandard) : 0 },
      { metric: "answeredYes", value: answer === "yes" },
    ];
    const capped = job.slices.some((s) => ctx.flaggedModels.has(s.model));
    return [
      {
        id,
        checkId: "batch",
        kind,
        stage: "pricing-option",
        job: job.id,
        model: null,
        fix: (state, scenario) =>
          moveTier(
            ctx.pricer,
            state,
            (s) => s.job === job.id && s.serviceTier === "standard",
            "batch",
            BATCH_ELIGIBLE_SHARE.value[scenario === "low" ? 0 : 1],
          ),
        evidence,
        assumptions: [
          BATCH_ELIGIBLE_SHARE.id,
          BACKGROUND_WORDS.id,
          INTERACTIVE_WORDS.id,
          WEEKEND_STEADY_RATIO.id,
          ACTIVE_DAY_SHARE.id,
          ...(shape.nightShare !== null ? [NIGHT_SHARE_MIN.id] : []),
        ],
        confidence: capped ? "Estimate" : "Likely",
        risk: "Low risk",
      },
    ];
  },
};

// Prompt caching (section 7.3). Measures each job's cache-read share against a target from the
// assumptions file. Cache writes are estimated from request counts, not from a fixed number of
// reads per write. Savings only when request counts exist and the job's input size is stable
// from day to day; otherwise an opportunity.

import { raiseCacheShare } from "../cost/fixes";
import { sliceDims } from "../cost/slices";
import { cls } from "../model/tokens";
import {
  CACHE_MIN_INPUT_MULTIPLE,
  CACHE_TARGET_SHARE,
  CACHE_WRITE_SHARE_NO_REQUESTS,
  CACHE_WRITES_PER_DAY,
  INPUT_STABILITY_MAX_CV,
} from "./assumptions";
import type { Check, CheckContext, Finding, JobView } from "./types";

function textInput(job: JobView, model: string): { input: number; read: number } {
  let input = 0;
  let read = 0;
  for (const s of job.slices) {
    if (s.model !== model) continue;
    for (const t of s.tokens) {
      if (t.direction !== "input" || t.modality !== "text") continue;
      input += t.count;
      if (t.cache === "read") read += t.count;
    }
  }
  return { input, read };
}

/** Coefficient of variation of daily average input per request. Null with under 3 days. */
export function inputStability(perDay: ReadonlyMap<string, [number, number]> | undefined): number | null {
  if (!perDay) return null;
  const values = [...perDay.values()].filter(([, r]) => r > 0).map(([i, r]) => i / r);
  if (values.length < 3) return null;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  if (mean === 0) return null;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance) / mean;
}

export const cachingCheck: Check = {
  id: "caching",
  requires: ["hasTokenUsage"],
  stage: "caching",
  run(job: JobView, ctx: CheckContext): Finding[] {
    const out: Finding[] = [];
    const models = [...new Set(job.slices.map((s) => s.model))].sort();
    for (const model of models) {
      const entry = ctx.pricer.prices.model(model);
      const slice = job.slices.find((s) => s.model === model);
      if (!entry || !slice) continue;
      if (!ctx.pricer.unit(sliceDims(slice), cls.read()).ok) continue;
      const { input, read } = textInput(job, model);
      if (input === 0) continue;
      const share = read / input;
      const [targetLow, targetHigh] = CACHE_TARGET_SHARE.value;
      if (share >= targetLow) continue;

      const monthlyRequests = job.requests?.get(model) ?? null;
      const avgInput = monthlyRequests ? input / monthlyRequests : null;
      if (avgInput !== null && avgInput < entry.minCacheable * CACHE_MIN_INPUT_MULTIPLE.value) continue;

      const cv = inputStability(job.dailyInputPerRequest?.get(model));
      const measured = monthlyRequests !== null && cv !== null && cv <= INPUT_STABILITY_MAX_CV.value;
      const requestsPerDay = monthlyRequests !== null ? monthlyRequests / 30 : null;
      const writeShare = (scenario: "low" | "high"): number => {
        if (requestsPerDay === null || requestsPerDay === 0) return CACHE_WRITE_SHARE_NO_REQUESTS.value[scenario === "low" ? 0 : 1];
        const writesPerDay = Math.min(requestsPerDay, CACHE_WRITES_PER_DAY.value[scenario === "low" ? 0 : 1]);
        return writesPerDay / requestsPerDay;
      };

      out.push({
        id: `caching:${job.id}:${model}`,
        checkId: "caching",
        kind: measured ? "savings" : "opportunity",
        stage: "caching",
        job: job.id,
        model,
        fix: (state, scenario) =>
          raiseCacheShare(
            ctx.pricer,
            state,
            (s) => s.job === job.id && s.origin === model,
            scenario === "low" ? targetLow : targetHigh,
            writeShare(scenario),
          ),
        evidence: [
          { metric: "cacheReadShare", value: share },
          { metric: "avgInputPerRequest", value: avgInput },
          { metric: "minCacheable", value: entry.minCacheable },
          { metric: "inputSizeVariation", value: cv },
          { metric: "hasRequestCounts", value: monthlyRequests !== null },
        ],
        assumptions: [
          CACHE_TARGET_SHARE.id,
          monthlyRequests !== null ? CACHE_WRITES_PER_DAY.id : CACHE_WRITE_SHARE_NO_REQUESTS.id,
          ...(monthlyRequests !== null ? [CACHE_MIN_INPUT_MULTIPLE.id, INPUT_STABILITY_MAX_CV.id] : []),
        ],
        confidence: measured && !ctx.flaggedModels.has(model) ? "Likely" : "Estimate",
        risk: "Low risk",
      });
    }
    return out;
  },
};

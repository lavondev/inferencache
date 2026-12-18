// Shared by the two model checks (section 7.3). A model change changes behavior, so both are
// always opportunities; they never count toward the "at least" total.

import { moveModel } from "../cost/fixes";
import type { ModelEntry } from "../pricing/table";
import { SMALLER_MODEL_CACHE_EXCLUDE, SMALLER_MODEL_LONG_INPUT, SMALLER_MODEL_OUTPUT_RATIO, TOKENIZER_FACTOR } from "./assumptions";
import type { CheckContext, Finding, JobView } from "./types";

/** [cautious, hopeful] multipliers on token counts when moving between models. */
export function tokenizerFactors(from: ModelEntry, to: ModelEntry): [low: number, high: number] {
  if (from.tokenizer === "claude-legacy" && to.tokenizer === "claude-current") return [TOKENIZER_FACTOR.value, 1];
  return [1, 1];
}

export function modelTokens(job: JobView, model: string) {
  let input = 0;
  let output = 0;
  let read = 0;
  for (const s of job.slices) {
    if (s.model !== model) continue;
    for (const t of s.tokens) {
      if (t.direction === "output") output += t.count;
      else {
        input += t.count;
        if (t.cache === "read") read += t.count;
      }
    }
  }
  return { input, output, read };
}

/** Why the smaller-model check doesn't fire for this job and model, or null when it does. */
export function smallerModelExclusion(job: JobView, model: string): string | null {
  const { input, output, read } = modelTokens(job, model);
  if (input === 0) return "no input";
  const requests = job.requests?.get(model) ?? null;
  if (requests === null || requests === 0) return "request counts are missing";
  if (read / input >= SMALLER_MODEL_CACHE_EXCLUDE.value) return "cache reads are half or more of input (agent-style reuse)";
  if (input / requests > SMALLER_MODEL_LONG_INPUT.value) return "average input per request is above 20K tokens (long-context work)";
  if (output / input >= SMALLER_MODEL_OUTPUT_RATIO.value) return "output isn't small relative to input";
  return null;
}

export function modelFinding(
  job: JobView,
  ctx: CheckContext,
  checkId: "smaller-model" | "successor",
  from: ModelEntry,
  to: ModelEntry,
  share: [number, number],
  extra: Finding["evidence"],
  assumptions: string[],
): Finding {
  const [factorLow, factorHigh] = tokenizerFactors(from, to);
  return {
    id: `${checkId}:${job.id}:${from.id}`,
    checkId,
    kind: "opportunity",
    stage: "model",
    job: job.id,
    model: from.id,
    target: to.id,
    fix: (state, scenario) =>
      moveModel(
        ctx.pricer,
        state,
        // Only traffic that started on this model and is still on it, so fixes commute: a
        // successor fix that moves other traffic onto this model doesn't feed this one.
        (s) => s.job === job.id && s.model === s.origin && ctx.pricer.prices.model(s.origin)?.id === from.id,
        to.id,
        scenario === "low" ? share[0] : share[1],
        scenario === "low" ? factorLow : factorHigh,
      ),
    evidence: [...extra, { metric: "tokenizerFactor", value: factorLow }],
    assumptions: factorLow !== 1 ? [...assumptions, TOKENIZER_FACTOR.id] : assumptions,
    confidence: ctx.flaggedModels.has(from.id) ? "Estimate" : factorLow !== 1 ? "Likely" : "Sure",
    risk: "Test first",
  };
}


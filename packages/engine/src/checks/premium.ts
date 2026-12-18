// Premium options (section 7.3): Priority Tier, fast mode or the long context window on a job
// that looks like background work becomes a question.

import { shapeSignal } from "./batch";
import { nameSignal } from "./names";
import type { Check } from "./types";

/**
 * Priority, fast mode or long context on a job that looks like background work: a question.
 * These options have no price in the table yet, so the question carries no dollars.
 */
export const premiumCheck: Check = {
  id: "premium",
  requires: [],
  requiresAny: ["hasServiceTier", "hasContextWindow", "hasSpeed"],
  stage: "pricing-option",
  run(job, ctx) {
    const { priority, fast, longContext } = job.premium;
    if (priority + fast + longContext === 0) return [];
    const signal = nameSignal(job.words);
    const looksBackground = (signal.background.length > 0 && signal.interactive.length === 0) || shapeSignal(job, ctx).agrees;
    if (!looksBackground) return [];
    const id = `premium:${job.id}`;
    if (ctx.answers[id] === "no") return [];
    return [
      {
        id,
        checkId: "premium",
        kind: "question",
        stage: "pricing-option",
        job: job.id,
        model: null,
        fix: null,
        evidence: [
          { metric: "priorityTokens", value: priority },
          { metric: "fastTokens", value: fast },
          { metric: "longContextTokens", value: longContext },
          { metric: "backgroundWords", value: signal.background.join(", ") },
        ],
        assumptions: [],
        confidence: "Estimate",
        risk: "Low risk",
      },
    ];
  },
};

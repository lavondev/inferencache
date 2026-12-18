// Newer, cheaper model (section 7.3). Uses the successor link in the price table, including the
// tokenizer factor. Always an opportunity: a model change changes behavior.

import { modelFinding } from "./model-common";
import type { Check, Finding } from "./types";

export const successorCheck: Check = {
  id: "successor",
  requires: ["hasTokenUsage"],
  stage: "model",
  run(job, ctx) {
    const out: Finding[] = [];
    for (const model of [...new Set(job.slices.map((s) => s.model))].sort()) {
      const from = ctx.pricer.prices.model(model);
      if (!from?.successor) continue;
      const to = ctx.pricer.prices.model(from.successor);
      if (!to) continue;
      out.push(modelFinding(job, ctx, "successor", from, to, [1, 1], [{ metric: "successor", value: to.id }], []));
    }
    return out;
  },
};

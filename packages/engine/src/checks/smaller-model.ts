// Smaller model (section 7.3). Needs request counts. It does not fire when cache reads are
// half or more of input (agent-style reuse), when requests average over 20K input tokens
// (long-context work), or when request counts are missing. When it fires it is an opportunity
// whose text asks for a side-by-side test. Never savings.

import { SMALLER_MODEL_CACHE_EXCLUDE, SMALLER_MODEL_LONG_INPUT, SMALLER_MODEL_OUTPUT_RATIO, SMALLER_MODEL_SHARE } from "./assumptions";
import { modelFinding, modelTokens, smallerModelExclusion } from "./model-common";
import type { Check, Finding } from "./types";

export const smallerModelCheck: Check = {
  id: "smaller-model",
  requires: ["hasRequestCounts", "hasTokenUsage"],
  stage: "model",
  run(job, ctx) {
    const out: Finding[] = [];
    for (const model of [...new Set(job.slices.map((s) => s.model))].sort()) {
      const from = ctx.pricer.prices.model(model);
      if (!from?.smaller) continue;
      const to = ctx.pricer.prices.model(from.smaller);
      if (!to || smallerModelExclusion(job, model) !== null) continue;
      const { input, output } = modelTokens(job, model);
      out.push(
        modelFinding(
          job,
          ctx,
          "smaller-model",
          from,
          to,
          SMALLER_MODEL_SHARE.value,
          [
            { metric: "outputPerInput", value: output / input },
            { metric: "avgInputPerRequest", value: input / (job.requests?.get(model) ?? 1) },
          ],
          [SMALLER_MODEL_OUTPUT_RATIO.id, SMALLER_MODEL_CACHE_EXCLUDE.id, SMALLER_MODEL_LONG_INPUT.id, SMALLER_MODEL_SHARE.id],
        ),
      );
    }
    return out;
  },
};

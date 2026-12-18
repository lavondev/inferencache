// Wording is produced from structured evidence at the report step (section 7.2). Checks return
// numbers; this file turns them into sentences a founder can forward.

import type { Evidence, Finding } from "../checks/types";
import type { Provider } from "../model/types";

export function usd(value: number): string {
  const sign = value < 0 ? "-" : "";
  const v = Math.abs(value);
  if (v > 0 && v < 10) return `${sign}$${v.toFixed(2)}`;
  return `${sign}$${Math.round(v)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
}

export function range(low: number, high: number): string {
  return low === high ? usd(low) : `${usd(low)}–${usd(high)}`;
}

export const pct = (x: number) => `${Math.round(x * 100)}%`;
export const thousands = (x: number) =>
  Math.round(x)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export function ev(evidence: readonly Evidence[], metric: string): Evidence["value"] {
  return evidence.find((e) => e.metric === metric)?.value ?? null;
}
const num = (evidence: readonly Evidence[], metric: string): number | null => {
  const v = ev(evidence, metric);
  return typeof v === "number" ? v : null;
};
const str = (evidence: readonly Evidence[], metric: string): string => {
  const v = ev(evidence, metric);
  return typeof v === "string" ? v : "";
};

export type CardText = { title: string; plain: string; evidenceText: string; steps: string[]; prompt: string };

export type WordingContext = {
  label: string;
  provider: Provider;
  modelName: string | null;
  modelId: string | null;
  targetName: string | null;
  targetId: string | null;
  /** "$4 in and $20 out per million tokens" for the current and target models. */
  modelPrices: string | null;
  targetPrices: string | null;
  periodDays: number;
};

function weekendSentence(e: readonly Evidence[]): string {
  const ratio = num(e, "weekendRatio");
  const active = num(e, "activeDayShare");
  const night = num(e, "nightShare");
  const parts: string[] = [];
  if (active !== null) parts.push(`it ran on ${pct(active)} of the days in the period`);
  if (ratio !== null) parts.push(`weekend volume was ${pct(ratio)} of weekday volume`);
  if (night !== null) parts.push(`${pct(night)} of its tokens were between midnight and 6 a.m. UTC`);
  return parts.length > 0 ? `${parts.join(", ")}.` : "";
}

export function cardText(f: Finding, c: WordingContext): CardText {
  const e = f.evidence;
  const anthropic = c.provider === "anthropic";
  switch (f.checkId) {
    case "batch": {
      const share = num(e, "batchTokenShare") ?? 0;
      const yes = ev(e, "answeredYes") === true;
      const api = anthropic ? "Message Batches API" : "Batch API";
      return {
        title: `Move ${c.label} to batch pricing`,
        plain: yes
          ? "You told us this job can wait for its results. Batch pricing costs half, and results usually arrive within hours."
          : "This job's name says it runs in the background, and it runs at a steady volume every day, weekends included. Batch pricing costs half, and results usually arrive within hours.",
        evidenceText: [
          yes ? `You answered that ${c.label} can wait.` : `The name "${c.label}" contains ${str(e, "backgroundWords")}; ${weekendSentence(e)}`,
          share > 0 ? `${pct(share)} of its tokens already use batch pricing; only the rest is counted.` : "None of it uses batch pricing yet.",
        ].join(" "),
        steps: [
          anthropic
            ? "Send this job's requests through the Message Batches API instead of one call at a time."
            : "Write this job's requests to a JSONL file and submit it through the Batch API with a 24-hour window.",
          "Keep the same model and prompts. Results arrive within 24 hours, usually much sooner.",
          "Compare a sample of batch results with today's output before switching fully.",
        ],
        prompt: `Move the ${c.label} job from one ${anthropic ? "Messages API" : "API"} call per item to the ${api}. Keep the same model and prompts. Submit each run's items as one batch, poll until it finishes, and write results the same way as today. Add a test that compares a sample of batch output with the current output.`,
      };
    }
    case "caching": {
      const share = num(e, "cacheReadShare") ?? 0;
      const avg = num(e, "avgInputPerRequest");
      return {
        title: `Cache the repeated instructions in ${c.label}`,
        plain:
          f.kind === "savings"
            ? "This job sends inputs of the same size every day, the sign of a fixed prompt template, and pays full price for the repeated part each time. Cached input costs a fraction as much."
            : "This job may send the same instructions with every request and pay full price for them each time. Cached input costs a fraction as much; measure the repeated share before counting on it.",
        evidenceText: `${c.modelName ?? "This model"} reads ${pct(share)} of its input from the provider's cache${
          avg !== null ? `, with requests averaging about ${thousands(avg)} input tokens` : ""
        }. Jobs with fixed instructions usually read 35% to 60% once caching is set up.${
          ev(e, "hasRequestCounts") === false ? " The export has no request counts, so this is an estimate." : ""
        }`,
        steps: anthropic
          ? [
              "Put the parts that never change first: tools, then the system prompt, then reference text.",
              "Move anything that changes per request (timestamps, user details, the question) after them.",
              "Turn on prompt caching for that fixed prefix and check the cache-read share a day later.",
            ]
          : [
              "Put the fixed instructions and examples first and keep them identical between requests.",
              "Move per-request input to the end of the prompt.",
              "Send a stable prompt_cache_key for requests that share a prefix, then check cached input a day later.",
            ],
        prompt: anthropic
          ? `In the ${c.label} code, reorder each request so tools, the system prompt and reference text come first and never change between calls. Move timestamps, user details and per-request input after them. Enable prompt caching (cache_control) on the stable prefix. Log cache_read_input_tokens so we can confirm the cached share rises above 35%.`
          : `In the ${c.label} code, make the instructions and examples an identical prefix on every request and put per-request input last. Pass a stable prompt_cache_key per prompt template. Log cached input tokens so we can confirm the cached share rises above 35%.`,
      };
    }
    case "successor": {
      const factor = num(e, "tokenizerFactor") ?? 1;
      return {
        title: `Test ${c.label} on ${c.targetName}`,
        plain: `${c.targetName} is the newer model in the same family and costs less per token than ${c.modelName}. A model change can change answers, so test it first.`,
        evidenceText: `This job runs on ${c.modelName}, at ${c.modelPrices}. ${c.targetName} is ${c.targetPrices}.${
          factor > 1 ? ` The newer model can count up to ${pct(factor - 1)} more tokens for the same text; the range allows for it.` : ""
        }`,
        steps: [
          `Switch the model id to ${c.targetId} in a test environment.`,
          "Run your regression tests, or 50 recent requests side by side.",
          "Read the migration notes: newer models can reject some older request options.",
        ],
        prompt: `Switch ${c.label} from ${c.modelId} to ${c.targetId} behind a config flag. Run the test suite and a side-by-side comparison on 50 recent requests, and list any request options the new model rejects.`,
      };
    }
    case "smaller-model": {
      const ratio = num(e, "outputPerInput") ?? 0;
      return {
        title: `Test a smaller model for ${c.label}`,
        plain: `This job reads a lot and writes very little back, the pattern of sorting, tagging and extraction work that a smaller model often handles. ${c.targetName} costs much less per token. Answers can differ, so compare them side by side before switching.`,
        evidenceText: `Writes about ${Math.max(1, Math.round(ratio * 1000))} tokens for every 1,000 it reads on ${c.modelName}, with short requests and little reuse of cached context.`,
        steps: [
          `Run the last 200 requests through ${c.targetName} next to ${c.modelName}.`,
          `Switch if the results match closely enough for this job, and keep ${c.modelName} for the cases that don't.`,
          "Watch the results for a week after switching.",
        ],
        prompt: `Add an offline comparison for ${c.label}: run the last 200 requests through ${c.targetId} and ${c.modelId}, and report how often the outputs match. If they match on 98% or more, make the model configurable and switch ${c.label} to ${c.targetId} behind a flag.`,
      };
    }
    default:
      return { title: f.checkId, plain: "", evidenceText: "", steps: [], prompt: "" };
  }
}

export function questionText(f: Finding, label: string, worth: string | null): { question: string; detail: string } {
  const e = f.evidence;
  switch (f.checkId) {
    case "batch": {
      const bg = str(e, "backgroundWords");
      const live = str(e, "interactiveWords");
      const parts = [
        bg ? `Its name suggests background work (${bg})` : "Most of its traffic arrives overnight",
        live ? `, but it also contains ${live}, which suggests someone may be waiting for the answer.` : ".",
        worth ? ` If it can wait, batch pricing would save about ${worth} a month.` : "",
      ];
      return { question: `Can ${label} wait up to a few hours for its results?`, detail: parts.join("") };
    }
    case "premium": {
      const options = [
        (num(e, "priorityTokens") ?? 0) > 0 ? "Priority Tier" : null,
        (num(e, "fastTokens") ?? 0) > 0 ? "fast mode" : null,
        (num(e, "longContextTokens") ?? 0) > 0 ? "the long (200K–1M) context window" : null,
      ].filter((x): x is string => x !== null);
      return {
        question: `Does ${label} need ${options.join(" and ")}?`,
        detail: `It looks like background work, and these options cost more than standard. Their prices aren't in our table yet, so the difference isn't counted.`,
      };
    }
    case "name-job": {
      return {
        question: `What does ${label} do?`,
        detail: `The export shows key IDs, not names. Give this key a short name (for example nightly-sync or support-chat) and the audit checks it for batch pricing.${
          worth ? ` If it runs in the background, batch pricing could save up to ${worth} a month.` : ""
        }`,
      };
    }
    default:
      return { question: f.id, detail: "" };
  }
}

export function changeText(f: Finding, label: string): string {
  const e = f.evidence;
  if (ev(e, "change") === "new") {
    return `${label} started spending in the last week, about ${usd(num(e, "runRateMonthlyUsd") ?? 0)} a month at its current rate. It isn't counted as waste.`;
  }
  return `Spending on ${label} rose ${(num(e, "ratio") ?? 1).toFixed(1)}× in the last week compared with the weeks before, about ${usd(
    num(e, "extraMonthlyUsd") ?? 0,
  )} more a month at that rate. It isn't counted as waste until someone confirms it shouldn't have happened.`;
}

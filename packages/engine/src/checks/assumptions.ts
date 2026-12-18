// Every number a check relies on, named and sourced (section 7.2). The report lists the
// assumptions each finding used. Where the source is our own estimate, it says so: these
// values are refined against real fixtures as they arrive (section 7.3).

export type Assumption<T> = {
  id: string;
  value: T;
  /** Where the number comes from. */
  source: string;
  /** Why it is reasonable, in one sentence a customer can read. */
  reason: string;
};

const ESTIMATE = "Inferencache estimate, not yet measured on customer data";

export const BATCH_ELIGIBLE_SHARE: Assumption<[low: number, high: number]> = {
  id: "BATCH_ELIGIBLE_SHARE",
  value: [0.75, 1],
  source: ESTIMATE,
  reason: "Not every request in a background job can wait for a batch (reruns someone is waiting on, for example), so the cautious case moves three quarters of it.",
};

export const WEEKEND_STEADY_RATIO: Assumption<number> = {
  id: "WEEKEND_STEADY_RATIO",
  value: 0.7,
  source: ESTIMATE,
  reason: "Traffic from people drops at weekends; scheduled jobs run at about the same volume every day. Weekend volume at 70% or more of weekday volume counts as steady.",
};

export const ACTIVE_DAY_SHARE: Assumption<number> = {
  id: "ACTIVE_DAY_SHARE",
  value: 0.75,
  source: ESTIMATE,
  reason: "A scheduled job runs on most days of the period; one that ran on fewer than three days in four doesn't look scheduled from daily data.",
};

export const NIGHT_SHARE_MIN: Assumption<number> = {
  id: "NIGHT_SHARE_MIN",
  value: 0.5,
  source: ESTIMATE,
  reason: "With hourly data, a job that does half or more of its work between 00:00 and 06:00 UTC looks scheduled rather than driven by people.",
};

export const BACKGROUND_WORDS: Assumption<readonly string[]> = {
  id: "BACKGROUND_WORDS",
  value: [
    "nightly", "night", "overnight", "batch", "batches", "cron", "backfill", "offline", "etl", "enrich", "enrichment",
    "eval", "evals", "scheduled", "schedule", "report", "reports", "reporting", "digest", "sync", "import", "export",
    "index", "indexer", "indexing", "pipeline", "job", "jobs", "worker", "bulk", "archive", "ingest", "ingestion",
    "daily", "weekly", "hourly", "queue",
  ],
  source: ESTIMATE,
  reason: "Words engineers use to name scheduled or background work. Names are matched as whole words.",
};

export const INTERACTIVE_WORDS: Assumption<readonly string[]> = {
  id: "INTERACTIVE_WORDS",
  value: [
    "chat", "support", "assistant", "live", "realtime", "copilot", "voice", "bot", "widget", "frontend", "ui", "api",
    "search", "board", "agent", "agents", "user", "users", "customer", "customers", "app", "web", "query", "autocomplete",
    "interactive", "endpoint", "server", "playground", "console",
  ],
  source: ESTIMATE,
  reason: "Words that suggest someone is waiting for the answer. Any of them turns a batch finding into a question.",
};

export const CACHE_TARGET_SHARE: Assumption<[low: number, high: number]> = {
  id: "CACHE_TARGET_SHARE",
  value: [0.35, 0.6],
  source: ESTIMATE,
  reason: "Jobs that send the same instructions with every request usually read a third to over half of their input from the cache once caching is set up.",
};

export const CACHE_MIN_INPUT_MULTIPLE: Assumption<number> = {
  id: "CACHE_MIN_INPUT_MULTIPLE",
  value: 1.5,
  source: "ENGINE-ARCHITECTURE.md 7.3",
  reason: "Prompts shorter than the provider's minimum cacheable length can't be cached; below 1.5 times that length there is too little to gain.",
};

export const CACHE_WRITES_PER_DAY: Assumption<[low: number, high: number]> = {
  id: "CACHE_WRITES_PER_DAY",
  value: [288, 24],
  source: "Anthropic prompt caching: a 5-minute cache lifetime, refreshed on each read",
  reason: "With steady traffic the cache lapses at most every 5 minutes (288 writes a day, the cautious case); with busy traffic it lapses about hourly (24).",
};

export const CACHE_WRITE_SHARE_NO_REQUESTS: Assumption<[low: number, high: number]> = {
  id: "CACHE_WRITE_SHARE_NO_REQUESTS",
  value: [0.2, 0.05],
  source: ESTIMATE,
  reason: "Without request counts, writes can't be estimated from traffic, so the cautious case assumes one cached token in five is a write.",
};

export const INPUT_STABILITY_MAX_CV: Assumption<number> = {
  id: "INPUT_STABILITY_MAX_CV",
  value: 0.25,
  source: ESTIMATE,
  reason: "Caching counts as savings only when the average input per request varies by less than 25% from day to day, a sign of a fixed prompt template.",
};

export const SMALLER_MODEL_OUTPUT_RATIO: Assumption<number> = {
  id: "SMALLER_MODEL_OUTPUT_RATIO",
  value: 0.03,
  source: ESTIMATE,
  reason: "Writing under 3 tokens for every 100 read is the pattern of sorting, tagging and extraction work.",
};

export const SMALLER_MODEL_CACHE_EXCLUDE: Assumption<number> = {
  id: "SMALLER_MODEL_CACHE_EXCLUDE",
  value: 0.5,
  source: "ENGINE-ARCHITECTURE.md 7.3",
  reason: "Jobs that read half or more of their input from the cache reuse a long context, as coding agents do; they read a lot and write little for a different reason.",
};

export const SMALLER_MODEL_LONG_INPUT: Assumption<number> = {
  id: "SMALLER_MODEL_LONG_INPUT",
  value: 20_000,
  source: "ENGINE-ARCHITECTURE.md 7.3",
  reason: "Requests averaging over 20,000 input tokens are long-document or long-context work, not simple classification.",
};

export const SMALLER_MODEL_SHARE: Assumption<[low: number, high: number]> = {
  id: "SMALLER_MODEL_SHARE",
  value: [0.5, 0.9],
  source: ESTIMATE,
  reason: "Some requests will still need the larger model after a side-by-side test.",
};

export const TOKENIZER_FACTOR: Assumption<number> = {
  id: "TOKENIZER_FACTOR",
  value: 1.35,
  source: "Anthropic: Claude 4.7 and later count about 1x to 1.35x as many tokens for the same text as Claude 4.6 and earlier",
  reason: "The cautious case for moving to a model with the newer tokenizer assumes 35% more tokens.",
};

export const CHANGE_MIN_DAYS: Assumption<number> = {
  id: "CHANGE_MIN_DAYS",
  value: 21,
  source: "ENGINE-ARCHITECTURE.md 7.3",
  reason: "Spikes and new keys need three weeks of history to compare against.",
};

export const CHANGE_SPIKE_RATIO: Assumption<number> = {
  id: "CHANGE_SPIKE_RATIO",
  value: 1.8,
  source: ESTIMATE,
  reason: "A last week at 1.8 times the earlier daily average is a change worth a look, not noise.",
};

export const CHANGE_MIN_MONTHLY_USD: Assumption<number> = {
  id: "CHANGE_MIN_MONTHLY_USD",
  value: 100,
  source: ESTIMATE,
  reason: "Changes worth less than $100 a month aren't shown.",
};

export const RUN_RATE_DIFFERENCE: Assumption<number> = {
  id: "RUN_RATE_DIFFERENCE",
  value: 0.25,
  source: "ENGINE-ARCHITECTURE.md section 6",
  reason: "The report shows a job's last-7-day run rate when it differs from the period average by more than 25%.",
};

export const MIN_CARD_USD: Assumption<number> = {
  id: "MIN_CARD_USD",
  value: 10,
  source: ESTIMATE,
  reason: "Report amounts are rounded to $10, so findings worth less than $10 a month in the best case aren't shown as cards.",
};

export const UNNAMED_JOBS_TO_ASK: Assumption<number> = {
  id: "UNNAMED_JOBS_TO_ASK",
  value: 5,
  source: ESTIMATE,
  reason: "When keys have no names, the report asks about the five biggest so the batch check can run.",
};

export const ALL_ASSUMPTIONS: readonly Assumption<unknown>[] = [
  BATCH_ELIGIBLE_SHARE,
  WEEKEND_STEADY_RATIO,
  ACTIVE_DAY_SHARE,
  NIGHT_SHARE_MIN,
  BACKGROUND_WORDS,
  INTERACTIVE_WORDS,
  CACHE_TARGET_SHARE,
  CACHE_MIN_INPUT_MULTIPLE,
  CACHE_WRITES_PER_DAY,
  CACHE_WRITE_SHARE_NO_REQUESTS,
  INPUT_STABILITY_MAX_CV,
  SMALLER_MODEL_OUTPUT_RATIO,
  SMALLER_MODEL_CACHE_EXCLUDE,
  SMALLER_MODEL_LONG_INPUT,
  SMALLER_MODEL_SHARE,
  TOKENIZER_FACTOR,
  CHANGE_MIN_DAYS,
  CHANGE_SPIKE_RATIO,
  CHANGE_MIN_MONTHLY_USD,
  RUN_RATE_DIFFERENCE,
  MIN_CARD_USD,
  UNNAMED_JOBS_TO_ASK,
];

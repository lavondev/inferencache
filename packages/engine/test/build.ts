// Builders for datasets made of facts, for unit tests of the cost model, checks and combining.

import { plainDate } from "../src/model/dates";
import type { Capability, Dataset, TokenCount, UsageFact } from "../src/model/types";

export type FactInput = Partial<Omit<UsageFact, "date" | "tokens">> & {
  date: string;
  model: string;
  uncached?: number;
  read?: number;
  w5?: number;
  w1?: number;
  output?: number;
  extraTokens?: TokenCount[];
};

export function fact(i: FactInput): UsageFact {
  const anthropic = (i.provider ?? (i.model.startsWith("claude") ? "anthropic" : "openai")) === "anthropic";
  const tokens: TokenCount[] = [
    { direction: "input", modality: "text", cache: "none", cacheTtl: null, count: i.uncached ?? 0 },
    { direction: "input", modality: "text", cache: "read", cacheTtl: null, count: i.read ?? 0 },
    { direction: "output", modality: "text", cache: "none", cacheTtl: null, count: i.output ?? 0 },
  ];
  if (i.w5) tokens.push({ direction: "input", modality: "text", cache: "write", cacheTtl: "5m", count: i.w5 });
  if (i.w1) tokens.push({ direction: "input", modality: "text", cache: "write", cacheTtl: "1h", count: i.w1 });
  return {
    date: plainDate(i.date),
    hour: i.hour ?? null,
    provider: anthropic ? "anthropic" : "openai",
    account: i.account ?? (anthropic ? "anthropic" : "proj_1"),
    workspace: i.workspace === undefined ? (anthropic ? "Default" : null) : i.workspace,
    apiKey: i.apiKey === undefined ? "job" : i.apiKey,
    model: i.model,
    serviceTier: i.serviceTier ?? "standard",
    contextWindow: i.contextWindow === undefined ? (anthropic ? "0-200k" : null) : i.contextWindow,
    speed: i.speed === undefined ? (anthropic ? "standard" : null) : i.speed,
    inferenceGeo: i.inferenceGeo === undefined ? (anthropic ? "global" : null) : i.inferenceGeo,
    tokens: [...tokens, ...(i.extraTokens ?? [])],
    requests: i.requests ?? null,
    webSearches: i.webSearches ?? 0,
    unknownValues: i.unknownValues ?? [],
  };
}

export function dataset(facts: UsageFact[], opts: { start?: string; end?: string; days?: number; caps?: Capability[] } = {}): Dataset {
  const start = opts.start ?? "2026-09-01";
  const days = opts.days ?? 30;
  const end = opts.end ?? `2026-09-${String(days).padStart(2, "0")}`;
  const caps = new Set<Capability>(opts.caps ?? ["hasTokenUsage", "hasServiceTier", "hasKeyNames"]);
  if (!opts.caps && facts.length > 0 && facts.every((f) => f.requests !== null)) caps.add("hasRequestCounts");
  return {
    providers: [...new Set(facts.map((f) => f.provider))].sort(),
    usage: facts,
    cost: [],
    usageFromCost: false,
    capabilities: [...caps].sort(),
    coverage: {
      periodStart: start,
      periodEnd: end,
      periodDays: days,
      periodSource: "file-name",
      daysWithUsage: new Set(facts.map((f) => f.date.toString())).size,
      missingDays: [],
      rows: facts.length,
      rejected: {},
      rejectedRows: 0,
      duplicateDayRows: 0,
    },
    files: [],
    accountNames: {},
    mappingConfirmed: false,
    notices: [],
  };
}

/** One fact per day for `days` days from Sep 1, 2026, with optional weekend scaling. */
export function daily(days: number, make: (date: string, i: number) => FactInput | FactInput[]): UsageFact[] {
  const out: UsageFact[] = [];
  for (let i = 0; i < days; i++) {
    const date = `2026-09-${String(i + 1).padStart(2, "0")}`;
    const made = make(date, i);
    for (const m of Array.isArray(made) ? made : [made]) out.push(fact(m));
  }
  return out;
}

/** Sep 2026: the 5th, 6th, 12th, 13th, 19th, 20th, 26th and 27th are weekend days. */
export const isSeptemberWeekend = (i: number) => [4, 5, 11, 12, 18, 19, 25, 26].includes(i);

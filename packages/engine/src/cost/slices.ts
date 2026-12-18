// Section 6: the cost model.
//
// The starting state is built directly from the facts: one slice per job and distinct price
// dimension (model, tier, context window, speed, geo, price period). It reproduces the bill
// exactly, so cost(initialState) equals the sum of fact costs, which a property test enforces.
// A fix is a function CostState → CostState that moves tokens between slices; it never creates
// or destroys tokens except through a declared token factor.

import { classKey } from "../model/tokens";
import type { ContextWindow, Dataset, Provider, ServiceTier, Speed, TokenClass, TokenCount, UsageFact } from "../model/types";
import { describeClass, type PriceDims, type Pricer } from "../pricing/pricer";

export type JobId = string;

export type Slice = {
  job: JobId;
  provider: Provider;
  model: string;
  /** The model this traffic ran on in the export. Fixes match on it, so they commute. */
  origin: string;
  serviceTier: ServiceTier;
  contextWindow: ContextWindow | null;
  speed: Speed | null;
  inferenceGeo: string | null;
  /** A date inside the price period this slice was priced in (prices have effective dates). */
  priceDate: string;
  /** Monthly-scaled counts. Only classes with a price. */
  tokens: TokenCount[];
  /** 1, or more after a model change whose tokenizer counts more tokens for the same text. */
  tokenFactor: number;
};

export type CostState = Slice[];

export type UnpricedTally = {
  model: string;
  provider: Provider;
  reason: string;
  /** Tokens over the whole period, unscaled. */
  tokens: number;
  /** Web searches over the whole period, which are priced per search. */
  searches: number;
};

export function sliceDims(s: Slice): PriceDims {
  return {
    provider: s.provider,
    model: s.model,
    date: s.priceDate,
    serviceTier: s.serviceTier,
    contextWindow: s.contextWindow,
    speed: s.speed,
    inferenceGeo: s.inferenceGeo,
  };
}

export function factDims(f: UsageFact): PriceDims {
  return {
    provider: f.provider,
    model: f.model,
    date: f.date.toString(),
    serviceTier: f.serviceTier,
    contextWindow: f.contextWindow,
    speed: f.speed,
    inferenceGeo: f.inferenceGeo,
    unknownValues: f.unknownValues,
  };
}

/** Cost of one slice in USD. Classes without a price cost nothing here; they're tracked as unpriced. */
export function sliceCost(s: Slice, pricer: Pricer): number {
  const d = sliceDims(s);
  let usd = 0;
  for (const t of s.tokens) {
    if (t.count === 0) continue;
    const p = pricer.unit(d, t);
    if (p.ok) usd += t.count * p.usdPerMTok;
  }
  return (usd * s.tokenFactor) / 1_000_000;
}

export function stateCost(state: CostState, pricer: Pricer): number {
  let usd = 0;
  for (const s of state) usd += sliceCost(s, pricer);
  return usd;
}

/** Cost of one fact's priced classes, unscaled. The reference the starting state must equal. */
export function factCost(f: UsageFact, pricer: Pricer): number {
  const d = factDims(f);
  let usd = 0;
  for (const t of f.tokens) {
    if (t.count === 0) continue;
    const p = pricer.unit(d, t);
    if (p.ok) usd += t.count * p.usdPerMTok;
  }
  return usd / 1_000_000;
}

/** A job is an API key, or the workspace when keys are absent. */
export function jobOf(f: { provider: Provider; apiKey: string | null; workspace: string | null; account: string }): JobId {
  if (f.apiKey) return `${f.provider}:key:${f.apiKey}`;
  if (f.workspace) return `${f.provider}:workspace:${f.workspace}`;
  return `${f.provider}:account:${f.account}`;
}

function priceBucket(pricer: Pricer, f: UsageFact): string {
  const entry = pricer.prices.model(f.model);
  if (!entry) return "none";
  return pricer.prices.period(entry, f.date.toString())?.effectiveFrom ?? "base";
}

export function sliceKey(s: Pick<Slice, "job" | "provider" | "model" | "serviceTier" | "contextWindow" | "speed" | "inferenceGeo">, bucket: string): string {
  return [s.job, s.provider, s.model, s.serviceTier, s.contextWindow ?? "", s.speed ?? "", s.inferenceGeo ?? "", bucket].join("|");
}

export type InitialState = {
  state: CostState;
  /** Multiplier from the period to a 30-day month. */
  scale: number;
  unpriced: UnpricedTally[];
  /** Job → day → cost, unscaled. */
  dailyCost: Map<JobId, Map<string, number>>;
  /** Job → day → tokens, unscaled. */
  dailyTokens: Map<JobId, Map<string, number>>;
  /** Job → hour → tokens, when the data is hourly. */
  hourlyTokens: Map<JobId, Map<number, number>>;
  /** Job → model → monthly requests, when the data has request counts. */
  requests: Map<JobId, Map<string, number>>;
  /** Job → model → day → [input tokens, requests], for input-size stability. */
  dailyInputPerRequest: Map<JobId, Map<string, Map<string, [number, number]>>>;
};

export const DAYS_PER_MONTH = 30;

/** Builds the starting state from usage facts. `periodDays` is the export's period (4.5). */
export function buildInitialState(dataset: Dataset, pricer: Pricer): InitialState {
  const periodDays = Math.max(1, dataset.coverage.periodDays);
  const scale = DAYS_PER_MONTH / periodDays;
  const slices = new Map<string, Slice & { counts: Map<string, number> }>();
  const unpriced = new Map<string, UnpricedTally>();
  const dailyCost = new Map<JobId, Map<string, number>>();
  const dailyTokens = new Map<JobId, Map<string, number>>();
  const hourlyTokens = new Map<JobId, Map<number, number>>();
  const requests = new Map<JobId, Map<string, number>>();
  const dailyInput = new Map<JobId, Map<string, Map<string, [number, number]>>>();
  const bump = <K>(m: Map<K, number>, k: K, v: number) => m.set(k, (m.get(k) ?? 0) + v);
  const sub = <K, V>(m: Map<K, V>, k: K, make: () => V): V => {
    let v = m.get(k);
    if (v === undefined) {
      v = make();
      m.set(k, v);
    }
    return v;
  };

  for (const f of dataset.usage) {
    const job = jobOf(f);
    const date = f.date.toString();
    const d = factDims(f);
    const priced: TokenCount[] = [];
    let factUsd = 0;
    let factTokens = 0;
    let factInput = 0;
    for (const t of f.tokens) {
      factTokens += t.count;
      if (t.direction === "input") factInput += t.count;
      if (t.count === 0) {
        priced.push(t);
        continue;
      }
      const p = pricer.unit(d, t);
      if (p.ok) {
        priced.push(t);
        factUsd += (t.count * p.usdPerMTok) / 1_000_000;
      } else {
        const key = `${f.provider}|${f.model}|${p.reason}`;
        const tally = sub(unpriced, key, () => ({ model: f.model, provider: f.provider, reason: p.reason, tokens: 0, searches: 0 }));
        tally.tokens += t.count;
      }
    }
    if (f.webSearches > 0) {
      const key = `${f.provider}|${f.model}|web search`;
      const tally = sub(unpriced, key, () => ({
        model: f.model,
        provider: f.provider,
        reason: "web searches are billed per search, and that price isn't in the table yet",
        tokens: 0,
        searches: 0,
      }));
      tally.searches += f.webSearches;
    }
    bump(sub(dailyCost, job, () => new Map()), date, factUsd);
    bump(sub(dailyTokens, job, () => new Map()), date, factTokens);
    if (f.hour !== null) bump(sub(hourlyTokens, job, () => new Map()), f.hour, factTokens);
    if (f.requests !== null) {
      bump(sub(requests, job, () => new Map()), f.model, f.requests * scale);
      const perDay = sub(sub(dailyInput, job, () => new Map()), f.model, () => new Map<string, [number, number]>());
      const cur = perDay.get(date) ?? [0, 0];
      perDay.set(date, [cur[0] + factInput, cur[1] + f.requests]);
    }
    if (priced.every((t) => t.count === 0)) continue;

    const base = {
      job,
      provider: f.provider,
      model: f.model,
      serviceTier: f.serviceTier,
      contextWindow: f.contextWindow,
      speed: f.speed,
      inferenceGeo: f.inferenceGeo,
    };
    const key = sliceKey(base, priceBucket(pricer, f));
    const slice = sub(slices, key, () => ({ ...base, origin: f.model, priceDate: date, tokens: [], tokenFactor: 1, counts: new Map<string, number>() }));
    if (date < slice.priceDate) slice.priceDate = date;
    for (const t of priced) bump(slice.counts, classKey(t), t.count * scale);
  }

  const state: CostState = [...slices.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, s]) => {
      const { counts, ...rest } = s;
      const tokens: TokenCount[] = [];
      for (const t of [...counts.keys()].sort()) {
        const [direction, modality, cache, ttl] = t.split(":") as [TokenClass["direction"], TokenClass["modality"], TokenClass["cache"], string];
        tokens.push({ direction, modality, cache, cacheTtl: ttl === "-" ? null : (ttl as TokenClass["cacheTtl"]), count: counts.get(t)! });
      }
      return { ...rest, tokens };
    });

  return {
    state,
    scale,
    unpriced: [...unpriced.values()].sort((a, b) => b.tokens - a.tokens || (a.model < b.model ? -1 : 1)),
    dailyCost,
    dailyTokens,
    hourlyTokens,
    requests,
    dailyInputPerRequest: dailyInput,
  };
}

/** Total tokens in a state, by class, ignoring token factors. Fixes must preserve it. */
export function tokenTotals(state: CostState): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of state) for (const t of s.tokens) out.set(classKey(t), (out.get(classKey(t)) ?? 0) + t.count);
  return out;
}

export function totalCount(state: CostState): number {
  let n = 0;
  for (const s of state) for (const t of s.tokens) n += t.count;
  return n;
}

export { describeClass };

// Unit prices for one token class under one set of price dimensions (section 5.1).
//
// Billed rates come before list prices: when a cost file shows what the customer actually paid
// per token class, that rate prices the starting state, so it equals the bill even for models
// missing from our table or with negotiated discounts. List prices are used for what-ifs and
// when no billed rate exists. A dimension we can't price makes the fact unpriced; it is never
// charged at standard rates by default.

import { classKey } from "../model/tokens";
import type { ContextWindow, Provider, ServiceTier, Speed, TokenClass } from "../model/types";
import type { Prices } from "./table";

export type PriceDims = {
  provider: Provider;
  model: string;
  /** ISO date: prices have effective dates. */
  date: string;
  serviceTier: ServiceTier;
  contextWindow: ContextWindow | null;
  speed: Speed | null;
  inferenceGeo: string | null;
  unknownValues?: readonly string[];
};

export type UnitPrice =
  | { ok: true; usdPerMTok: number; basis: "billed" | "list" }
  | { ok: false; reason: string };

/** Tier key for billed rates. `*` means the cost file didn't say (OpenAI line items). */
export type BilledTier = ServiceTier | "*";

export type BilledRate = {
  provider: Provider;
  model: string;
  tokenClass: TokenClass;
  tier: BilledTier;
  amountUsd: number;
  tokens: number;
};

export function billedRateKey(provider: Provider, model: string, c: TokenClass, tier: BilledTier): string {
  return `${provider}|${model}|${classKey(c)}|${tier}`;
}

export class BilledRates {
  private rates = new Map<string, BilledRate>();

  constructor(rates: readonly BilledRate[] = []) {
    for (const r of rates) this.rates.set(billedRateKey(r.provider, r.model, r.tokenClass, r.tier), r);
  }

  /** USD per million tokens, or null. */
  get(provider: Provider, model: string, c: TokenClass, tier: BilledTier): number | null {
    const r = this.rates.get(billedRateKey(provider, model, c, tier));
    return r && r.tokens > 0 ? (r.amountUsd / r.tokens) * 1_000_000 : null;
  }

  all(): BilledRate[] {
    return [...this.rates.values()];
  }

  get size(): number {
    return this.rates.size;
  }
}

/** Why a set of dimensions can't be priced, or null when it can. */
export function dimensionProblem(d: PriceDims): string | null {
  if (d.unknownValues && d.unknownValues.length > 0) {
    return `values that aren't on the documented lists (${d.unknownValues.join(", ")})`;
  }
  if (d.contextWindow === "200k-1M") return "long-context (200K–1M) prices aren't in the price table yet";
  if (d.speed === "fast") return "fast-mode prices aren't in the price table yet";
  if (d.inferenceGeo === "us") return "US-only inference prices aren't in the price table yet";
  return null;
}

export class Pricer {
  constructor(
    readonly prices: Prices,
    readonly billed: BilledRates = new BilledRates(),
    /** A steady discount found by reconciliation, applied to list prices only. */
    readonly discount = 1,
  ) {}

  withDiscount(discount: number): Pricer {
    return new Pricer(this.prices, this.billed, discount);
  }

  withoutBilled(): Pricer {
    return new Pricer(this.prices, new BilledRates(), 1);
  }

  /** The price the engine uses: billed rate first, then list price. */
  unit(d: PriceDims, c: TokenClass): UnitPrice {
    const problem = dimensionProblem(d);
    if (problem) return { ok: false, reason: problem };
    const model = this.prices.model(d.model)?.id ?? d.model;

    const exact = this.billed.get(d.provider, d.model, c, d.serviceTier) ?? this.billed.get(d.provider, model, c, d.serviceTier);
    if (exact !== null) return { ok: true, usdPerMTok: exact, basis: "billed" };
    // A rate whose tier the cost file didn't give is a standard-tier rate (DECISIONS.md).
    const base =
      this.billed.get(d.provider, d.model, c, "*") ??
      this.billed.get(d.provider, d.model, c, "standard") ??
      this.billed.get(d.provider, model, c, "*") ??
      this.billed.get(d.provider, model, c, "standard");
    if (base !== null) {
      if (d.serviceTier === "standard" || d.serviceTier === "unknown") return { ok: true, usdPerMTok: base, basis: "billed" };
      const m = this.prices.tierMultiplier(d.provider, d.serviceTier);
      if (m !== null) return { ok: true, usdPerMTok: base * m, basis: "billed" };
    }
    return this.list(d, c);
  }

  /** List price only, with the tier multiplier and any steady discount. */
  list(d: PriceDims, c: TokenClass): UnitPrice {
    const problem = dimensionProblem(d);
    if (problem) return { ok: false, reason: problem };
    if (d.serviceTier === "unknown") return { ok: false, reason: "the service tier isn't known" };
    const m = this.prices.tierMultiplier(d.provider, d.serviceTier);
    if (m === null) return { ok: false, reason: `the ${d.serviceTier.replace(/_/g, " ")} tier has no price in the table` };
    const entry = this.prices.model(d.model);
    if (!entry) return { ok: false, reason: "the model isn't in the price table" };
    const p = this.prices.listPrice(d.model, c, d.date);
    if (p === null) return { ok: false, reason: `no list price for ${describeClass(c)} on this model` };
    return { ok: true, usdPerMTok: p * m * this.discount, basis: "list" };
  }
}

export function describeClass(c: TokenClass): string {
  const modality = c.modality === "text" ? "" : `${c.modality} `;
  if (c.direction === "output") return `${modality}output`;
  if (c.cache === "read") return `${modality}cache reads`;
  if (c.cache === "write") return `${modality}cache writes${c.cacheTtl ? ` (${c.cacheTtl})` : " (no duration given)"}`;
  return `${modality}input`;
}

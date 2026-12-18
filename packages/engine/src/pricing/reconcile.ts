// 5.2 Reconciliation: computed list cost (usage × our price table) against billed cost (what
// the provider charged), at the finest grain both files share. This is the main trust
// mechanism: it proves the price table on the customer's own bill, finds models we can't
// price, and finds discounts.

import { compareIso } from "../model/dates";
import { classKey } from "../model/tokens";
import type { CostType, Dataset, Provider, UsageFact } from "../model/types";
import { BilledRates, type BilledRate, describeClass, Pricer, type PriceDims } from "./pricer";
import type { Prices } from "./table";

/** Within 0.5%, or $0.01 a day, whichever is larger. */
export const RECONCILE_RELATIVE = 0.005;
export const RECONCILE_ABSOLUTE_USD = 0.01;
/** Models we can't price above this share of billed cost are a headline problem (5.2). */
export const UNPRICED_HEADLINE_SHARE = 0.1;
/** Days needed before a constant ratio counts as steady rather than chance. */
export const STEADY_MIN_DAYS = 3;

export function withinTolerance(listUsd: number, billedUsd: number): boolean {
  return Math.abs(billedUsd - listUsd) <= Math.max(RECONCILE_RELATIVE * Math.abs(billedUsd), RECONCILE_ABSOLUTE_USD);
}

export type ReconciliationStatus = "no-billed-data" | "nothing-to-compare" | "match" | "steady-ratio" | "uneven";

export type DayReconciliation = {
  date: string;
  listUsd: number;
  billedUsd: number;
  /**
   * Models with usage on this day that we couldn't price at list. When the cost file names the
   * model on each row and bills each of them that day, they are set aside on both sides and the
   * rest of the day is compared. Otherwise the day can't be compared.
   */
  unpricedModels: string[];
  withinTolerance: boolean | null;
};

export type LineItemJoin = {
  total: number;
  /** Line items whose tokens equal the usage file's tokens for the same day, key, model and class. */
  tokenExact: number;
  /** Line items whose list cost is within tolerance of the billed amount. */
  dollarsWithinTolerance: number;
  mismatches: { date: string; apiKey: string | null; model: string; tokenClass: string; billedTokens: number; usageTokens: number }[];
};

export type BilledRateCheck = {
  provider: Provider;
  model: string;
  tokenClass: string;
  tier: string;
  billedPerMTok: number;
  listPerMTok: number | null;
  /** True when the billed rate equals our list price (within a millionth). */
  equalsList: boolean | null;
};

export type Reconciliation = {
  status: ReconciliationStatus;
  grain: "line-item" | "day" | null;
  days: DayReconciliation[];
  lineItems: LineItemJoin | null;
  /** billed ÷ list over comparable days. */
  ratio: number | null;
  billedTotalUsd: number;
  /** Billed dollars explained by models we can't price at list. */
  unpricedBilledUsd: number;
  unpricedBilledShare: number;
  unpricedModels: string[];
  /** Models on days that didn't reconcile; their findings are capped at "Estimate". */
  flaggedModels: string[];
  nonTokenCosts: { costType: CostType; amountUsd: number }[];
  /** Billed lines with no usage behind them, such as other API capabilities. */
  billedWithoutUsage: { model: string | null; amountUsd: number }[];
  /** Anthropic: billed cost is a steady fraction of usage; the file may be filtered to one workspace. */
  workspaceFilterWarning: boolean;
  /** Anthropic Priority Tier usage was left out: it isn't in the cost data. */
  priorityExcludedTokens: number;
  billedRateChecks: BilledRateCheck[];
};

const PRIORITY = new Set(["priority", "priority_on_demand"]);

function dims(f: UsageFact): PriceDims {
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

/** List cost of a usage fact's priced classes, and whether any non-zero class was unpriced. */
function listCost(pricer: Pricer, f: UsageFact): { usd: number; unpriced: boolean } {
  let usd = 0;
  let unpriced = false;
  for (const t of f.tokens) {
    if (t.count === 0) continue;
    const p = pricer.list(dims(f), t);
    if (p.ok) usd += (t.count * p.usdPerMTok) / 1_000_000;
    else unpriced = true;
  }
  return { usd, unpriced };
}

const anthropicJoinKey = (date: string, model: string | null, tier: string | null, cw: string | null, geo: string | null, speed: string | null, cls: string) =>
  [date, model ?? "", tier ?? "", cw ?? "", geo ?? "", speed ?? "", cls].join("|");

/**
 * Billed rates per token class (5.1). OpenAI line items carry quantities, so the rate is
 * amount ÷ quantity. Anthropic cost rows don't, so the rate needs the usage file: cost_usd ÷
 * the usage tokens on the same day, model, tier, context window, token type, geo and speed,
 * summed across keys and workspaces.
 */
export function billedRatesFrom(dataset: Dataset): { rates: BilledRates; notes: string[] } {
  const notes: string[] = [];
  const out = new Map<string, BilledRate>();
  const add = (r: Omit<BilledRate, "amountUsd" | "tokens">, amount: number, tokens: number) => {
    const key = `${r.provider}|${r.model}|${classKey(r.tokenClass)}|${r.tier}`;
    const prev = out.get(key);
    if (prev) {
      prev.amountUsd += amount;
      prev.tokens += tokens;
    } else out.set(key, { ...r, amountUsd: amount, tokens });
  };

  // OpenAI: a line item's tier isn't given. If the usage file shows another tier for the same
  // model, the rate could be a blend, so it isn't used.
  const lineItemModels = new Set(dataset.cost.filter((c) => c.provider === "openai" && c.quantity).map((c) => c.model));
  const mixedTier = new Set(
    dataset.usageFromCost
      ? []
      : dataset.usage
          .filter((f) => f.provider === "openai" && f.serviceTier !== "standard" && lineItemModels.has(f.model))
          .map((f) => f.model)
          .sort(),
  );
  for (const c of dataset.cost) {
    if (c.provider !== "openai" || !c.model || !c.tokenClass || !c.quantity || c.unknownValues.length > 0) continue;
    if (mixedTier.has(c.model)) continue;
    add({ provider: "openai", model: c.model, tokenClass: c.tokenClass, tier: "*" }, c.amountUsd, c.quantity);
  }
  if (mixedTier.size > 0) {
    notes.push(
      `Billed rates weren't used for ${[...mixedTier].join(", ")}: the usage file shows more than one service tier, and the cost file doesn't say which tier each line item is.`,
    );
  }

  const anthropicCost = dataset.cost.filter((c) => c.provider === "anthropic" && c.costType === "tokens" && c.tokenClass);
  if (anthropicCost.length > 0) {
    const tokens = new Map<string, number>();
    for (const f of dataset.usage) {
      if (f.provider !== "anthropic") continue;
      for (const t of f.tokens) {
        const key = anthropicJoinKey(f.date.toString(), f.model, f.serviceTier, f.contextWindow, f.inferenceGeo, f.speed, classKey(t));
        tokens.set(key, (tokens.get(key) ?? 0) + t.count);
      }
    }
    for (const c of anthropicCost) {
      if (!c.model || !c.tokenClass || !c.serviceTier || c.unknownValues.length > 0) continue;
      const n = tokens.get(
        anthropicJoinKey(c.date.toString(), c.model, c.serviceTier, c.contextWindow, c.inferenceGeo, c.speed, classKey(c.tokenClass)),
      );
      if (n && n > 0) add({ provider: "anthropic", model: c.model, tokenClass: c.tokenClass, tier: c.serviceTier }, c.amountUsd, n);
    }
  }
  return { rates: new BilledRates([...out.values()]), notes };
}

export function reconcile(dataset: Dataset, prices: Prices): Reconciliation {
  const pricer = new Pricer(prices);
  const tokenCost = dataset.cost.filter((c) => c.costType === "tokens");
  const nonToken = new Map<CostType, number>();
  for (const c of dataset.cost) if (c.costType !== "tokens") nonToken.set(c.costType, (nonToken.get(c.costType) ?? 0) + c.amountUsd);
  const billedTotalUsd = dataset.cost.reduce((s, c) => s + c.amountUsd, 0);
  const { rates } = billedRatesFrom(dataset);
  const billedRateChecks: BilledRateCheck[] = rates.all().filter((r) => r.tokens > 0).map((r) => {
    const billedPerMTok = (r.amountUsd / r.tokens) * 1_000_000;
    const list = prices.listPrice(r.model, r.tokenClass, dataset.coverage.periodEnd ?? "9999-12-31");
    return {
      provider: r.provider,
      model: r.model,
      tokenClass: describeClass(r.tokenClass),
      tier: r.tier,
      billedPerMTok,
      listPerMTok: list,
      equalsList: list === null ? null : Math.abs(billedPerMTok - list) <= Math.max(1e-6 * list, 1e-9),
    };
  });

  const base = {
    billedTotalUsd,
    nonTokenCosts: [...nonToken.entries()].map(([costType, amountUsd]) => ({ costType, amountUsd })),
    billedRateChecks,
  };
  if (dataset.cost.length === 0) {
    return {
      ...base,
      status: "no-billed-data",
      grain: null,
      days: [],
      lineItems: null,
      ratio: null,
      unpricedBilledUsd: 0,
      unpricedBilledShare: 0,
      unpricedModels: [],
      flaggedModels: [],
      billedWithoutUsage: [],
      workspaceFilterWarning: false,
      priorityExcludedTokens: 0,
    };
  }

  // Usage at list price, by day. Anthropic Priority Tier is billed separately and isn't in the
  // cost data, so it is left out; otherwise every Priority customer would look overcharged.
  const usage = dataset.usageFromCost ? [] : dataset.usage;
  let priorityExcludedTokens = 0;
  const listByDay = new Map<string, number>();
  const listByDayModel = new Map<string, Map<string, number>>();
  const unpricedByDay = new Map<string, Set<string>>();
  const modelsByDay = new Map<string, Set<string>>();
  const unpricedModels = new Set<string>();
  for (const f of usage) {
    const date = f.date.toString();
    if (f.provider === "anthropic" && PRIORITY.has(f.serviceTier)) {
      priorityExcludedTokens += f.tokens.reduce((s, t) => s + t.count, 0);
      continue;
    }
    const { usd, unpriced } = listCost(pricer, f);
    listByDay.set(date, (listByDay.get(date) ?? 0) + usd);
    if (!listByDayModel.has(date)) listByDayModel.set(date, new Map());
    const byModel = listByDayModel.get(date)!;
    byModel.set(f.model, (byModel.get(f.model) ?? 0) + usd);
    if (!modelsByDay.has(date)) modelsByDay.set(date, new Set());
    modelsByDay.get(date)!.add(f.model);
    if (unpriced) {
      if (!unpricedByDay.has(date)) unpricedByDay.set(date, new Set());
      unpricedByDay.get(date)!.add(f.model);
      unpricedModels.add(f.model);
    }
  }
  const billedByDay = new Map<string, number>();
  const billedByDayModel = new Map<string, Map<string, number>>();
  /** Days with a billed row that doesn't name its model: unpriced models can't be set aside. */
  const daysWithUnnamedRows = new Set<string>();
  for (const c of tokenCost) {
    const date = c.date.toString();
    billedByDay.set(date, (billedByDay.get(date) ?? 0) + c.amountUsd);
    if (!c.model) {
      daysWithUnnamedRows.add(date);
      continue;
    }
    if (!billedByDayModel.has(date)) billedByDayModel.set(date, new Map());
    const byModel = billedByDayModel.get(date)!;
    byModel.set(c.model, (byModel.get(c.model) ?? 0) + c.amountUsd);
  }

  // Billed dollars of unpriced models on days where they could be set aside (day grain only).
  let separatedUnpricedBilledUsd = 0;
  const allDays = [...new Set([...listByDay.keys(), ...billedByDay.keys()])].sort(compareIso);
  const days: DayReconciliation[] = allDays
    .filter((d) => (listByDay.get(d) ?? 0) !== 0 || (billedByDay.get(d) ?? 0) !== 0)
    .map((date) => {
      const listUsd = listByDay.get(date) ?? 0;
      const billedUsd = billedByDay.get(date) ?? 0;
      const unpriced = [...(unpricedByDay.get(date) ?? [])].sort();
      if (unpriced.length === 0) return { date, listUsd, billedUsd, unpricedModels: unpriced, withinTolerance: withinTolerance(listUsd, billedUsd) };

      // Set the unpriced models aside only when the cost file bills each of them by name that
      // day. If one isn't there (a name mismatch, or a cost file without models), subtracting
      // would leave its cost in the comparison and make a correct price table look wrong.
      const billedModels = billedByDayModel.get(date);
      const separable = !daysWithUnnamedRows.has(date) && unpriced.every((m) => (billedModels?.get(m) ?? 0) > 0);
      if (!separable) return { date, listUsd, billedUsd, unpricedModels: unpriced, withinTolerance: null };
      const listModels = listByDayModel.get(date)!;
      const unpricedList = unpriced.reduce((s, m) => s + (listModels.get(m) ?? 0), 0);
      const unpricedBilled = unpriced.reduce((s, m) => s + billedModels!.get(m)!, 0);
      separatedUnpricedBilledUsd += unpricedBilled;
      const pricedList = listUsd - unpricedList;
      const pricedBilled = billedUsd - unpricedBilled;
      return {
        date,
        listUsd: pricedList,
        billedUsd: pricedBilled,
        unpricedModels: unpriced,
        // A day that was all unpriced usage has nothing left to compare.
        withinTolerance: pricedList === 0 && pricedBilled === 0 ? null : withinTolerance(pricedList, pricedBilled),
      };
    });

  // ---- Line-item join (OpenAI cost grouped by line item): day, key, snapshot, modality, class.
  let lineItems: LineItemJoin | null = null;
  let unpricedBilledUsd = 0;
  const billedWithoutUsage = new Map<string | null, number>();
  const lineModelsOff = new Set<string>();
  const lines = tokenCost.filter((c) => c.provider === "openai" && c.model && c.tokenClass && c.quantity !== null);
  if (lines.length > 0 && usage.length > 0) {
    const usageTokens = new Map<string, number>();
    const usageFact = new Map<string, UsageFact>();
    for (const f of usage) {
      if (f.provider !== "openai") continue;
      for (const t of f.tokens) {
        const key = [f.date.toString(), f.apiKey ?? "", f.model, classKey(t)].join("|");
        usageTokens.set(key, (usageTokens.get(key) ?? 0) + t.count);
        usageFact.set(key, f);
      }
    }
    const join: LineItemJoin = { total: lines.length, tokenExact: 0, dollarsWithinTolerance: 0, mismatches: [] };
    for (const c of lines) {
      const key = [c.date.toString(), c.apiKey ?? "", c.model!, classKey(c.tokenClass!)].join("|");
      const u = usageTokens.get(key) ?? 0;
      if (u === c.quantity) join.tokenExact++;
      else {
        join.mismatches.push({
          date: c.date.toString(),
          apiKey: c.apiKey,
          model: c.model!,
          tokenClass: describeClass(c.tokenClass!),
          billedTokens: c.quantity!,
          usageTokens: u,
        });
        if (u === 0) billedWithoutUsage.set(c.model, (billedWithoutUsage.get(c.model) ?? 0) + c.amountUsd);
      }
      const p = pricer.list(
        { provider: "openai", model: c.model!, date: c.date.toString(), serviceTier: "standard", contextWindow: null, speed: null, inferenceGeo: null },
        c.tokenClass!,
      );
      if (!p.ok) {
        unpricedBilledUsd += c.amountUsd;
        unpricedModels.add(c.model!);
      } else if (withinTolerance((c.quantity! * p.usdPerMTok) / 1_000_000, c.amountUsd)) join.dollarsWithinTolerance++;
      else lineModelsOff.add(c.model!);
    }
    lineItems = join;
  } else if (lines.length > 0) {
    // Cost-only upload: billed line items whose model or class has no list price.
    for (const c of lines) {
      const p = pricer.list(
        { provider: "openai", model: c.model!, date: c.date.toString(), serviceTier: "standard", contextWindow: null, speed: null, inferenceGeo: null },
        c.tokenClass!,
      );
      if (!p.ok) {
        unpricedBilledUsd += c.amountUsd;
        unpricedModels.add(c.model!);
      }
    }
  } else {
    // Day grain: where the cost file names the unpriced models, their billed rows are what they
    // cost. Elsewhere, the gap on days with unpriced usage is.
    unpricedBilledUsd += separatedUnpricedBilledUsd;
    for (const d of days) if (d.withinTolerance === null && d.unpricedModels.length > 0) {
      const separated = d.listUsd === 0 && d.billedUsd === 0;
      if (!separated) unpricedBilledUsd += Math.max(0, d.billedUsd - d.listUsd);
    }
    for (const d of days) {
      if ((listByDay.get(d.date) ?? 0) === 0 && d.billedUsd !== 0 && usage.length > 0) {
        billedWithoutUsage.set(null, (billedWithoutUsage.get(null) ?? 0) + d.billedUsd);
      }
    }
  }

  // ---- Status.
  const comparable = days.filter((d) => d.withinTolerance !== null);
  let status: ReconciliationStatus;
  let ratio: number | null = null;
  const flagged = new Set<string>(lineModelsOff);
  if (usage.length === 0 && !dataset.usageFromCost) status = "nothing-to-compare";
  else if (dataset.usageFromCost) status = lines.length > 0 && unpricedBilledUsd === 0 && billedRateChecks.every((c) => c.equalsList !== false) ? "match" : "nothing-to-compare";
  else if (comparable.length === 0) status = "nothing-to-compare";
  else {
    const listSum = comparable.reduce((s, d) => s + d.listUsd, 0);
    const billedSum = comparable.reduce((s, d) => s + d.billedUsd, 0);
    ratio = listSum > 0 ? billedSum / listSum : null;
    if (comparable.every((d) => d.withinTolerance) && lineModelsOff.size === 0) status = "match";
    else if (
      ratio !== null &&
      comparable.length >= STEADY_MIN_DAYS &&
      comparable.every((d) => withinTolerance(d.listUsd * ratio!, d.billedUsd))
    ) {
      status = "steady-ratio";
    } else {
      status = "uneven";
      for (const d of comparable) if (!d.withinTolerance) for (const m of modelsByDay.get(d.date) ?? []) flagged.add(m);
    }
  }

  const anthropic = dataset.providers.includes("anthropic") && dataset.cost.some((c) => c.provider === "anthropic");
  return {
    ...base,
    status,
    grain: lines.length > 0 ? "line-item" : "day",
    days,
    lineItems,
    ratio,
    unpricedBilledUsd,
    unpricedBilledShare: billedTotalUsd > 0 ? unpricedBilledUsd / billedTotalUsd : 0,
    unpricedModels: [...unpricedModels].sort(),
    flaggedModels: [...flagged].sort(),
    billedWithoutUsage: [...billedWithoutUsage.entries()].map(([model, amountUsd]) => ({ model, amountUsd })),
    workspaceFilterWarning: anthropic && status === "steady-ratio" && ratio !== null && ratio < 1,
    priorityExcludedTokens,
  };
}

// 5.1 The price table: data in prices.json, validated by a Zod schema when it loads.
//
// Prices are keyed by token class, have effective dates, and are looked up by exact snapshot
// first, then by family. A class, tier or dimension with no price is unpriced, never charged
// at another class's price or at standard rates by default.

import * as z from "zod/mini";
import { classKey } from "../model/tokens";
import type { Provider, ServiceTier, TokenClass } from "../model/types";
import rawTable from "./prices.json";

const isoDate = z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/));
const classKeyPattern = /^(input|output):(text|audio|image):(none|read|write):(-|5m|1h|30m|12h)$/;

const PricePeriod = z.object({
  /** Null: in effect from the model's release, as far as we know. */
  effectiveFrom: z.nullable(isoDate),
  source: z.string().check(z.minLength(8)),
  checkedOn: isoDate,
  perMTok: z.record(z.string().check(z.regex(classKeyPattern)), z.number().check(z.gte(0))),
});

const ModelEntry = z.object({
  id: z.string().check(z.minLength(1)),
  provider: z.enum(["anthropic", "openai"]),
  name: z.string().check(z.minLength(1)),
  tier: z.nullable(z.enum(["top", "mid", "small"])),
  tokenizer: z.enum(["claude-legacy", "claude-current", "openai"]),
  minCacheable: z.number().check(z.int(), z.gte(0)),
  successor: z.nullable(z.string()),
  smaller: z.nullable(z.string()),
  note: z.optional(z.string()),
  prices: z.array(PricePeriod).check(z.minLength(1)),
});

const TierPrices = z.object({
  multipliers: z.record(z.string(), z.number().check(z.gt(0))),
  source: z.string(),
  checkedOn: isoDate,
  note: z.string(),
});

export const PriceTableSchema = z
  .object({
    version: z.string(),
    currency: z.literal("USD"),
    unit: z.literal("per million tokens"),
    tiers: z.object({ anthropic: TierPrices, openai: TierPrices }),
    models: z.array(ModelEntry),
  })
  .check(
    z.refine(
      (t) => {
        const ids = new Set(t.models.map((m) => m.id));
        return t.models.every(
          (m) => (m.successor === null || ids.has(m.successor)) && (m.smaller === null || ids.has(m.smaller)),
        );
      },
      { message: "Every successor and smaller-model id must exist in the table" },
    ),
    z.refine((t) => new Set(t.models.map((m) => m.id)).size === t.models.length, {
      message: "Model ids must be unique",
    }),
  );

export type PriceTable = z.infer<typeof PriceTableSchema>;
export type ModelEntry = z.infer<typeof ModelEntry>;
export type PricePeriod = z.infer<typeof PricePeriod>;

export function loadPriceTable(raw: unknown): PriceTable {
  const parsed = PriceTableSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`prices.json is invalid: ${parsed.error.message}`);
  return parsed.data;
}

export const defaultPriceTable: PriceTable = loadPriceTable(rawTable);

/** Lowercase and trimmed, provider prefixes removed. Dots stay dots. */
export function normalizeModelId(raw: string): string {
  return raw.trim().toLowerCase().replace(/^(anthropic|openai)[./:]/, "");
}

/** The family of a dated snapshot: `gpt-5.4-mini-2026-03-17` → `gpt-5.4-mini`. */
export function familyOf(id: string): string {
  return id.replace(/[-@](\d{4}-\d{2}-\d{2}|\d{8})$/, "");
}

export class Prices {
  private byId = new Map<string, ModelEntry>();
  private byName = new Map<string, ModelEntry>();

  constructor(readonly table: PriceTable) {
    for (const m of table.models) {
      this.byId.set(m.id, m);
      this.byName.set(m.name.toLowerCase(), m);
    }
  }

  get version(): string {
    return this.table.version;
  }

  /** Exact snapshot first, then family (5.1). */
  model(raw: string): ModelEntry | null {
    const id = normalizeModelId(raw);
    return this.byId.get(id) ?? this.byId.get(familyOf(id)) ?? null;
  }

  /** Maps a display name ("Claude Opus 5.5") to its id, for cost files that show names. */
  idForName(raw: string): string | null {
    return this.byName.get(raw.trim().toLowerCase())?.id ?? null;
  }

  /** The price period in effect on a date: the latest one that started on or before it. */
  period(entry: ModelEntry, isoDate: string): PricePeriod | null {
    let best: PricePeriod | null = null;
    for (const p of entry.prices) {
      if (p.effectiveFrom !== null && p.effectiveFrom > isoDate) continue;
      if (best === null || (p.effectiveFrom ?? "") > (best.effectiveFrom ?? "")) best = p;
    }
    return best;
  }

  /** List price per million tokens for one class, or null when the table has none. */
  listPrice(raw: string, c: TokenClass, isoDate: string): number | null {
    const entry = this.model(raw);
    if (!entry) return null;
    return this.period(entry, isoDate)?.perMTok[classKey(c)] ?? null;
  }

  tierMultiplier(provider: Provider, tier: ServiceTier): number | null {
    return this.table.tiers[provider].multipliers[tier] ?? null;
  }

  providerOf(raw: string): Provider | null {
    const known = this.model(raw);
    if (known) return known.provider;
    const id = normalizeModelId(raw);
    if (id.startsWith("claude")) return "anthropic";
    if (/^(gpt|o\d|chatgpt|codex|text-embedding|dall-e|whisper|tts)/.test(id)) return "openai";
    return null;
  }

  name(raw: string): string {
    return this.model(raw)?.name ?? raw;
  }
}

export const defaultPrices = new Prices(defaultPriceTable);

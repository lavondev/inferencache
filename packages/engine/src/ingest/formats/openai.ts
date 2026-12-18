// OpenAI dashboard exports (section 4.3, "Confirmed formats"), confirmed from real files with
// rows on Dec 1, 2026.
//
// Both date rows by `start_time` (Unix seconds at the start of a UTC day): the ISO columns mix
// `…T00:00:00` and `…T00:00:00+00:00` inside one file. `user_email` and `user_id` are personal
// data and are never read.

import { cls } from "../../model/tokens";
import type { CostFact, Modality, ServiceTier, TokenClass, TokenCount, UsageFact } from "../../model/types";
import { cell, type FactResult, type FormatAdapter, looseTokens, type Read, readAmount, readCount, type Row, type RowContext } from "./adapter";

const TIME_COLUMNS = ["start_time", "end_time", "start_time_iso", "end_time_iso"];

/** A row with only the four time columns filled proves the day had no usage. */
function isEmptyDay(row: Row, columns: readonly string[]): boolean {
  return columns.every((c) => TIME_COLUMNS.includes(c) || row.get(c).trim() === "");
}

const ACTIVITY_HEADER = [
  "start_time",
  "end_time",
  "start_time_iso",
  "end_time_iso",
  "project_id",
  "num_model_requests",
  "user_id",
  "api_key_id",
  "model",
  "batch",
  "service_tier",
  "input_tokens",
  "output_tokens",
  "input_cached_tokens",
  "input_cache_write_tokens",
  "input_cache_write_30m_tokens",
  "input_cache_write_12h_tokens",
  "input_uncached_tokens",
  "input_text_tokens",
  "output_text_tokens",
  "input_cached_text_tokens",
  "input_audio_tokens",
  "input_cached_audio_tokens",
  "output_audio_tokens",
  "input_image_tokens",
  "input_cached_image_tokens",
  "output_image_tokens",
  "api_source",
];

const ACTIVITY_COUNTS = ACTIVITY_HEADER.filter((c) => c.endsWith("_tokens") || c === "num_model_requests");
const ACTIVITY_READ = ACTIVITY_HEADER.filter((c) => !["user_id", "api_source", "start_time_iso", "end_time_iso"].includes(c));

/** `service_tier` values: `default` is the standard tier; the others map one to one. */
const OPENAI_TIERS: Record<string, ServiceTier> = {
  default: "standard",
  standard: "standard",
  flex: "flex",
  priority: "priority",
  scale: "scale",
  batch: "batch",
};

/** The organization when a row has no project. */
export const OPENAI_ACCOUNT = "openai";

export const openaiActivity: FormatAdapter = {
  id: "openai-activity",
  kind: "usage",
  provider: "openai",
  label: "OpenAI usage export (Activity, completions)",
  required: ACTIVITY_READ,
  optional: ["user_id", "api_source", "start_time_iso", "end_time_iso"],
  fixtures: ["openai_completions_usage_2026-11-01_2026-12-01.csv"],
  dateColumn: "start_time",
  countColumns: ACTIVITY_COUNTS,
  amountColumns: [],
  toFacts(row, ctx): FactResult {
    const reject = (reason: Extract<FactResult, { kind: "rejected" }>["reason"]): FactResult => ({
      kind: "rejected",
      reason,
      tokens: looseTokens(row, ctx, ["input_tokens", "output_tokens"]),
    });
    const parsed = ctx.date(row.get("start_time"));
    if (!parsed) return reject("bad-date");
    if (isEmptyDay(row, ACTIVITY_READ)) return { kind: "coverage", date: parsed.date.toString() };

    const n: Record<string, number> = {};
    for (const c of ACTIVITY_COUNTS) {
      const v: Read<number> = readCount(row, ctx, c);
      if (!v.ok) return reject(v.reason);
      n[c] = v.value;
    }
    const get = (c: string) => n[c] ?? 0;

    // Totals must agree with their parts. `input_tokens` includes cached tokens; whether it
    // also counts cache writes isn't known yet (no real file has any), so both readings pass.
    const uncachedParts = get("input_text_tokens") + get("input_audio_tokens") + get("input_image_tokens");
    const cachedParts = get("input_cached_text_tokens") + get("input_cached_audio_tokens") + get("input_cached_image_tokens");
    const outputParts = get("output_text_tokens") + get("output_audio_tokens") + get("output_image_tokens");
    const writes = get("input_cache_write_tokens");
    const inputOk =
      get("input_tokens") === get("input_uncached_tokens") + get("input_cached_tokens") ||
      get("input_tokens") === get("input_uncached_tokens") + get("input_cached_tokens") + writes;
    if (
      uncachedParts !== get("input_uncached_tokens") ||
      cachedParts !== get("input_cached_tokens") ||
      outputParts !== get("output_tokens") ||
      !inputOk
    ) {
      return reject("token-columns-disagree");
    }

    const model = cell(row, "model");
    if (model === null) return reject("missing-model");

    const unknownValues: string[] = [];
    const batchRaw = (cell(row, "batch") ?? "").toLowerCase();
    const tierRaw = cell(row, "service_tier");
    let serviceTier: ServiceTier;
    if (batchRaw === "true") serviceTier = "batch";
    else {
      if (batchRaw !== "false") unknownValues.push(`batch=${cell(row, "batch") ?? "(empty)"}`);
      const mapped = tierRaw === null ? undefined : OPENAI_TIERS[tierRaw.toLowerCase()];
      if (mapped) serviceTier = mapped;
      else {
        serviceTier = "unknown";
        unknownValues.push(`service_tier=${tierRaw ?? "(empty)"}`);
      }
    }

    const tokens: TokenCount[] = [];
    const add = (c: TokenClass, value: number) => tokens.push({ ...c, count: value });
    const modalities: Modality[] = ["text", "audio", "image"];
    for (const m of modalities) {
      add(cls.input(m), get(`input_${m}_tokens`));
      add(cls.read(m), get(`input_cached_${m}_tokens`));
      add(cls.output(m), get(`output_${m}_tokens`));
    }
    // OpenAI cache writes have 30-minute and 12-hour durations. A write total that isn't split
    // by duration is recorded with no duration, and has no price. Modality isn't given; text
    // is assumed (DECISIONS.md).
    const w30 = get("input_cache_write_30m_tokens");
    const w12 = get("input_cache_write_12h_tokens");
    if (w30 > 0) add(cls.write("30m"), w30);
    if (w12 > 0) add(cls.write("12h"), w12);
    if (writes > w30 + w12) add(cls.write(null), writes - w30 - w12);

    const fact: UsageFact = {
      date: parsed.date,
      hour: parsed.hour,
      provider: "openai",
      account: cell(row, "project_id") ?? OPENAI_ACCOUNT,
      workspace: null,
      apiKey: cell(row, "api_key_id"),
      model: model.toLowerCase(),
      serviceTier,
      contextWindow: null,
      speed: null,
      inferenceGeo: null,
      tokens: tokens.filter((t) => t.count > 0 || t.modality === "text"),
      requests: get("num_model_requests"),
      webSearches: 0,
      unknownValues,
    };
    return { kind: "usage", fact };
  },
};

const COST_HEADER = [
  "start_time",
  "end_time",
  "start_time_iso",
  "end_time_iso",
  "amount_value",
  "amount_currency",
  "quantity",
  "quantity_unit",
  "line_item",
  "user_id",
  "api_key_id",
  "project_id",
  "organization_id",
  "project_name",
  "organization_name",
  "user_email",
  "api_source",
];
const COST_READ = COST_HEADER.filter(
  (c) => !["user_id", "user_email", "api_source", "start_time_iso", "end_time_iso", "organization_name"].includes(c),
);

/** Line-item classes seen in real files. Anything else is unpriced and reported, never guessed. */
const LINE_ITEM_CLASSES: Record<string, (m: Modality) => TokenClass> = {
  input: (m) => cls.input(m),
  "cached input": (m) => cls.read(m),
  output: (m) => cls.output(m),
};

export type LineItem = { model: string; modality: Modality | null; className: string };

/** `gpt-image-1.5-2025-12-16 image, output` → model, modality, class. Split at the last ", ". */
export function parseLineItem(raw: string): LineItem | null {
  const at = raw.lastIndexOf(", ");
  if (at <= 0) return null;
  const left = raw.slice(0, at).trim();
  const className = raw.slice(at + 2).trim().toLowerCase();
  const m = /^(\S+)(?:\s+(text|image|audio))?$/i.exec(left);
  if (!m || className === "") return null;
  return {
    model: m[1]!.toLowerCase(),
    modality: m[2] ? (m[2].toLowerCase() as Modality) : null,
    className,
  };
}

export const openaiCost: FormatAdapter = {
  id: "openai-cost",
  kind: "cost",
  provider: "openai",
  label: "OpenAI cost export",
  required: COST_READ,
  optional: ["user_id", "user_email", "api_source", "start_time_iso", "end_time_iso", "organization_name"],
  fixtures: ["openai_cost_2026-11-01_2026-12-01.csv", "openai_cost_by_line_item_2026-11-01_2026-12-01.csv"],
  dateColumn: "start_time",
  countColumns: ["quantity"],
  amountColumns: ["amount_value"],
  toFacts(row: Row, ctx: RowContext): FactResult {
    const parsed = ctx.date(row.get("start_time"));
    if (!parsed) return { kind: "rejected", reason: "bad-date", tokens: looseTokens(row, ctx, ["quantity"]) };
    if (isEmptyDay(row, COST_READ)) return { kind: "coverage", date: parsed.date.toString() };

    const amount = readAmount(row, ctx, "amount_value");
    if (!amount.ok) return { kind: "rejected", reason: amount.reason, tokens: looseTokens(row, ctx, ["quantity"]) };
    if (amount.value === null) return { kind: "coverage", date: parsed.date.toString() };

    const unknownValues: string[] = [];
    const currency = (cell(row, "amount_currency") ?? "usd").toLowerCase();
    if (currency !== "usd") unknownValues.push(`amount_currency=${currency}`);

    let model: string | null = null;
    let tokenClass: TokenClass | null = null;
    let quantity: number | null = null;
    const lineItemRaw = cell(row, "line_item");
    if (lineItemRaw !== null) {
      const item = parseLineItem(lineItemRaw);
      if (!item) return { kind: "rejected", reason: "bad-line-item", tokens: looseTokens(row, ctx, ["quantity"]) };
      model = item.model;
      const make = LINE_ITEM_CLASSES[item.className];
      if (make) tokenClass = make(item.modality ?? "text");
      else unknownValues.push(`line_item_class=${item.className}`);
      const unit = (cell(row, "quantity_unit") ?? "").toLowerCase();
      if (unit === "tokens") {
        const q = readCount(row, ctx, "quantity");
        if (!q.ok) return { kind: "rejected", reason: q.reason, tokens: 0 };
        quantity = q.value;
      } else if (unit !== "") {
        unknownValues.push(`quantity_unit=${unit}`);
      }
    }

    const fact: CostFact = {
      date: parsed.date,
      provider: "openai",
      account: cell(row, "project_id") ?? cell(row, "organization_id") ?? OPENAI_ACCOUNT,
      accountName: cell(row, "project_name"),
      workspace: null,
      apiKey: cell(row, "api_key_id"),
      model,
      serviceTier: null,
      contextWindow: null,
      speed: null,
      inferenceGeo: null,
      tokenClass,
      quantity,
      costType: lineItemRaw === null || tokenClass !== null ? "tokens" : "unknown",
      amountUsd: amount.value,
      unknownValues,
    };
    return { kind: "cost", fact };
  },
};

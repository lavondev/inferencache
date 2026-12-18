// The engine's core shapes: facts (one row of usage or cost at a fixed grain), the dataset
// that ingest produces, and the capabilities a dataset can support. See ENGINE-ARCHITECTURE.md
// sections 4.4 and 4.5.

import type { Temporal } from "temporal-polyfill";

export type PlainDate = Temporal.PlainDate;

export type Provider = "anthropic" | "openai";

/**
 * The provider's service tier. `scale` is OpenAI's Scale Tier, which the spec's list leaves
 * out although 4.3 says OpenAI tiers map one to one; it is kept so it can be reported by name.
 * It has no price, so its usage is unpriced (DECISIONS.md).
 */
export type ServiceTier =
  | "standard"
  | "batch"
  | "priority"
  | "priority_on_demand"
  | "flex"
  | "flex_discount"
  | "scale"
  | "unknown";

export type ContextWindow = "0-200k" | "200k-1M";
export type Speed = "standard" | "fast";

export type Direction = "input" | "output";
export type Modality = "text" | "audio" | "image";
export type CacheState = "none" | "read" | "write";
export type CacheTtl = "5m" | "1h" | "30m" | "12h";

/** A token class: what a count of tokens is, so it can be priced exactly (4.4). */
export type TokenClass = {
  direction: Direction;
  modality: Modality;
  cache: CacheState;
  /** Writes only. Null for a write whose duration the export doesn't give. */
  cacheTtl: CacheTtl | null;
};

export type TokenCount = TokenClass & {
  /** A safe integer, 0 or more, before monthly scaling. */
  count: number;
};

/** One row of usage at a fixed grain (4.4). */
export type UsageFact = {
  date: PlainDate;
  /** 0–23 when the source has hourly buckets. */
  hour: number | null;
  provider: Provider;
  /** Organization or project id. */
  account: string;
  workspace: string | null;
  apiKey: string | null;
  /** Canonical id when known, or the raw value. Dots stay dots. */
  model: string;
  serviceTier: ServiceTier;
  contextWindow: ContextWindow | null;
  speed: Speed | null;
  inferenceGeo: string | null;
  tokens: TokenCount[];
  requests: number | null;
  webSearches: number;
  /**
   * Values that aren't on the documented lists, as `column=value`. A fact with any of these is
   * unpriced and reported, never charged at a default rate.
   */
  unknownValues: string[];
};

export type CostType = "tokens" | "web_search" | "code_execution" | "session_usage" | "unknown";

/**
 * One row of billed cost. The spec puts `billedUsd` on Fact; cost files are kept as their own
 * fact type because they describe the same usage as the usage file at a different grain, and
 * summing both would count the bill twice (DECISIONS.md).
 */
export type CostFact = {
  date: PlainDate;
  provider: Provider;
  account: string;
  /** OpenAI `project_name`, the only place OpenAI names appear. */
  accountName: string | null;
  workspace: string | null;
  apiKey: string | null;
  /** Null for costs that aren't tokens, and for cost files with no grouping. */
  model: string | null;
  serviceTier: ServiceTier | null;
  contextWindow: ContextWindow | null;
  speed: Speed | null;
  inferenceGeo: string | null;
  tokenClass: TokenClass | null;
  /** Tokens billed on this line, when the file says (OpenAI line items). */
  quantity: number | null;
  costType: CostType;
  /** Can be negative: credits and refunds exist. */
  amountUsd: number;
  unknownValues: string[];
};

export type Capability =
  | "hasTokenUsage"
  | "hasRequestCounts"
  | "hasHourly"
  | "hasServiceTier"
  | "hasKeyNames"
  | "hasBilledCost"
  | "hasLineItems"
  | "hasContextWindow"
  | "hasSpeed";

export type RejectReason =
  | "bad-date"
  | "bad-number"
  | "negative-tokens"
  | "fractional-tokens"
  | "unsafe-integer"
  | "too-few-columns"
  | "too-many-columns"
  | "unclosed-quote"
  | "token-columns-disagree"
  | "missing-model"
  | "bad-line-item";

export type FormatId =
  | "anthropic-console-usage"
  | "anthropic-console-cost"
  | "anthropic-claude-code-team"
  | "openai-activity"
  | "openai-cost"
  | "mapped-usage";

export type Encoding = "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";

export type PeriodSource = "empty-day-rows" | "file-name" | "facts" | "none";

export type FileSummary = {
  name: string;
  format: FormatId;
  kind: "usage" | "cost" | "other";
  provider: Provider | null;
  encoding: Encoding;
  delimiter: string;
  dateFormat: string | null;
  rows: number;
  /** Rows that only mark a day as covered (OpenAI empty days). */
  coverageRows: number;
  rejected: Partial<Record<RejectReason, number>>;
  periodStart: string | null;
  periodEnd: string | null;
  periodSource: PeriodSource;
  /** Cost files: "line-item" when grouped by line item, "day" when not grouped. */
  costGrain: "line-item" | "day" | null;
  mappingConfirmed: boolean;
  warnings: string[];
};

export type Coverage = {
  /** ISO dates, inclusive. Null when no file says. */
  periodStart: string | null;
  periodEnd: string | null;
  periodDays: number;
  periodSource: PeriodSource;
  /** Days with any token usage. */
  daysWithUsage: number;
  /** Days inside the period that no uploaded file covers. */
  missingDays: string[];
  rows: number;
  rejected: Partial<Record<RejectReason, number>>;
  rejectedRows: number;
  /** Rows dropped because another uploaded file already covered that day. */
  duplicateDayRows: number;
};

export type Dataset = {
  providers: Provider[];
  usage: UsageFact[];
  cost: CostFact[];
  /** True when the usage facts were derived from a cost file's line items (no usage file). */
  usageFromCost: boolean;
  capabilities: Capability[];
  coverage: Coverage;
  files: FileSummary[];
  /** Account (project) id to name, from OpenAI cost files grouped by project. */
  accountNames: Record<string, string>;
  /** True when any file was read through a column mapping the user confirmed. */
  mappingConfirmed: boolean;
  notices: string[];
};

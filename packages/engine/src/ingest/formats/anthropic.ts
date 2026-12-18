// Anthropic Console exports (section 4.3, "Confirmed formats").
//
// The three headers are confirmed from real files downloaded on Dec 1, 2026, which had no data
// rows. The column values come from Anthropic's API reference, as the spec says: the Console
// CSV uses the API's column names. Every value is checked against these lists; a value that
// isn't on them leaves the row unpriced and is reported. The first real file with rows confirms
// or corrects them.

import { cls } from "../../model/tokens";
import type { CostType, ServiceTier, TokenClass, UsageFact } from "../../model/types";
import { cell, type FactResult, type FormatAdapter, looseTokens, oneOf, readAmount, readCount } from "./adapter";

/** `usage_type` is the API's `service_tier` under another name. */
export const ANTHROPIC_USAGE_TYPES = [
  "standard",
  "batch",
  "flex",
  "flex_discount",
  "priority",
  "priority_on_demand",
] as const;
/** On the API's cost endpoint, `service_tier` is only standard or batch. */
export const ANTHROPIC_COST_USAGE_TYPES = ["standard", "batch"] as const;
export const ANTHROPIC_CONTEXT_WINDOWS = ["0-200k", "200k-1M"] as const;
export const ANTHROPIC_GEOS = ["global", "us", "not_available"] as const;
export const ANTHROPIC_SPEEDS = ["standard", "fast"] as const;
export const ANTHROPIC_COST_TYPES = ["tokens", "web_search", "code_execution", "session_usage"] as const;
export const ANTHROPIC_TOKEN_TYPES: Record<string, TokenClass> = {
  uncached_input_tokens: cls.input(),
  cache_read_input_tokens: cls.read(),
  "cache_creation.ephemeral_5m_input_tokens": cls.write("5m"),
  "cache_creation.ephemeral_1h_input_tokens": cls.write("1h"),
  output_tokens: cls.output(),
};

/** The Console export has no organization column; one file is one organization. */
export const ANTHROPIC_ACCOUNT = "anthropic";

const USAGE_TOKEN_COLUMNS: [string, TokenClass][] = [
  ["usage_input_tokens_no_cache", cls.input()],
  ["usage_input_tokens_cache_write_5m", cls.write("5m")],
  ["usage_input_tokens_cache_write_1h", cls.write("1h")],
  ["usage_input_tokens_cache_read", cls.read()],
  ["usage_output_tokens", cls.output()],
];

const USAGE_TOKEN_NAMES = USAGE_TOKEN_COLUMNS.map(([c]) => c);

export const anthropicConsoleUsage: FormatAdapter = {
  id: "anthropic-console-usage",
  kind: "usage",
  provider: "anthropic",
  label: "Anthropic Console API usage export",
  required: [
    "usage_date_utc",
    "model_version",
    "api_key",
    "workspace",
    "usage_type",
    "context_window",
    "usage_input_tokens_no_cache",
    "usage_input_tokens_cache_write_5m",
    "usage_input_tokens_cache_write_1h",
    "usage_input_tokens_cache_read",
    "usage_output_tokens",
    "web_search_count",
    "inference_geo",
    "speed",
  ],
  optional: [],
  fixtures: ["claude_api_tokens_2026_11_02_to_2026_12_01.csv"],
  dateColumn: "usage_date_utc",
  countColumns: [...USAGE_TOKEN_NAMES, "web_search_count"],
  amountColumns: [],
  toFacts(row, ctx): FactResult {
    const reject = (reason: Parameters<typeof rejectWith>[0]) => rejectWith(reason, looseTokens(row, ctx, USAGE_TOKEN_NAMES));
    const parsed = ctx.date(row.get("usage_date_utc"));
    if (!parsed) return reject("bad-date");

    const tokens: UsageFact["tokens"] = [];
    for (const [column, c] of USAGE_TOKEN_COLUMNS) {
      const n = readCount(row, ctx, column);
      if (!n.ok) return reject(n.reason);
      tokens.push({ ...c, count: n.value });
    }
    const searches = readCount(row, ctx, "web_search_count");
    if (!searches.ok) return reject(searches.reason);

    const rawModel = cell(row, "model_version");
    if (rawModel === null) {
      if (tokens.every((t) => t.count === 0) && searches.value === 0) return { kind: "coverage", date: parsed.date.toString() };
      return reject("missing-model");
    }

    const unknownValues: string[] = [];
    const tier = oneOf(cell(row, "usage_type"), ANTHROPIC_USAGE_TYPES, "usage_type", unknownValues);
    const fact: UsageFact = {
      date: parsed.date,
      hour: parsed.hour,
      provider: "anthropic",
      account: ANTHROPIC_ACCOUNT,
      workspace: cell(row, "workspace"),
      apiKey: cell(row, "api_key"),
      model: ctx.prices.idForName(rawModel) ?? rawModel.toLowerCase(),
      serviceTier: (tier ?? "unknown") as ServiceTier,
      contextWindow: oneOf(cell(row, "context_window"), ANTHROPIC_CONTEXT_WINDOWS, "context_window", unknownValues),
      speed: oneOf(cell(row, "speed"), ANTHROPIC_SPEEDS, "speed", unknownValues),
      inferenceGeo: oneOf(cell(row, "inference_geo"), ANTHROPIC_GEOS, "inference_geo", unknownValues),
      tokens,
      requests: null,
      webSearches: searches.value,
      unknownValues,
    };
    if (cell(row, "usage_type") === null) unknownValues.push("usage_type=(empty)");
    return { kind: "usage", fact };
  },
};

function rejectWith(reason: Extract<FactResult, { kind: "rejected" }>["reason"], tokens: number): FactResult {
  return { kind: "rejected", reason, tokens };
}

export const anthropicConsoleCost: FormatAdapter = {
  id: "anthropic-console-cost",
  kind: "cost",
  provider: "anthropic",
  label: "Anthropic Console cost export",
  required: [
    "usage_date_utc",
    "model",
    "usage_type",
    "context_window",
    "token_type",
    "cost_usd",
    "cost_type",
    "inference_geo",
    "speed",
  ],
  optional: [],
  fixtures: ["claude_api_cost_2026_11_02_to_2026_12_01.csv"],
  dateColumn: "usage_date_utc",
  countColumns: [],
  amountColumns: ["cost_usd"],
  toFacts(row, ctx): FactResult {
    const parsed = ctx.date(row.get("usage_date_utc"));
    if (!parsed) return { kind: "rejected", reason: "bad-date", tokens: 0 };
    const amount = readAmount(row, ctx, "cost_usd");
    if (!amount.ok) return { kind: "rejected", reason: amount.reason, tokens: 0 };
    if (amount.value === null) return { kind: "coverage", date: parsed.date.toString() };

    const unknownValues: string[] = [];
    const rawModel = cell(row, "model");
    const tokenType = cell(row, "token_type");
    let tokenClass: TokenClass | null = null;
    if (tokenType !== null) {
      tokenClass = ANTHROPIC_TOKEN_TYPES[tokenType] ?? null;
      if (!tokenClass) unknownValues.push(`token_type=${tokenType}`);
    }
    const costType = oneOf(cell(row, "cost_type"), ANTHROPIC_COST_TYPES, "cost_type", unknownValues);
    return {
      kind: "cost",
      fact: {
        date: parsed.date,
        provider: "anthropic",
        account: ANTHROPIC_ACCOUNT,
        accountName: null,
        workspace: null,
        apiKey: null,
        model: rawModel === null ? null : (ctx.prices.idForName(rawModel) ?? rawModel.toLowerCase()),
        serviceTier: oneOf(cell(row, "usage_type"), ANTHROPIC_COST_USAGE_TYPES, "usage_type", unknownValues),
        contextWindow: oneOf(cell(row, "context_window"), ANTHROPIC_CONTEXT_WINDOWS, "context_window", unknownValues),
        speed: oneOf(cell(row, "speed"), ANTHROPIC_SPEEDS, "speed", unknownValues),
        inferenceGeo: oneOf(cell(row, "inference_geo"), ANTHROPIC_GEOS, "inference_geo", unknownValues),
        tokenClass,
        quantity: null,
        costType: (costType ?? "unknown") as CostType,
        amountUsd: amount.value,
        unknownValues,
      },
    };
  },
};

/**
 * Console → Claude Code usage. One row per person for the whole period, with no dates, models
 * or tokens, so it can't feed the cost model; its spend also overlaps the API usage export.
 * v1 detects it and says which file to upload instead. `User` is personal data and is never read.
 */
export const anthropicClaudeCodeTeam: FormatAdapter = {
  id: "anthropic-claude-code-team",
  kind: "other",
  provider: "anthropic",
  label: "Anthropic Claude Code per-person report",
  required: ["User", "Spend (USD)", "Lines accepted"],
  optional: [],
  fixtures: ["claude_code_team_2026_11_02_to_2026_12_01.csv"],
  dateColumn: null,
  countColumns: [],
  amountColumns: [],
  toFacts: () => ({ kind: "ignored" }),
};

export const CLAUDE_CODE_TEAM_MESSAGE =
  "This is the Claude Code per-person report. For the audit, upload the API usage export from the same sidebar (Spending & usage → API usage).";

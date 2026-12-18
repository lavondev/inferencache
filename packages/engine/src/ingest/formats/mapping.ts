// The mapping step (section 4.3). When no adapter matches a file's headers, or more than one
// does, the user sees the columns we found with our best guess for each and confirms them.
// Only an explicit confirmation lets the audit run on an unknown layout, and the report then
// says "column mapping confirmed by you."
//
// The guesses use loose alternative names. They are only ever suggestions shown to the user;
// they are never applied without confirmation.

import { cls } from "../../model/tokens";
import type { Provider, ServiceTier, TokenClass, UsageFact } from "../../model/types";
import { cell, type FactResult, type FormatAdapter, looseTokens, readCount } from "./adapter";

export type MappingField =
  | "date"
  | "model"
  | "apiKey"
  | "workspace"
  | "uncachedInput"
  | "cacheRead"
  | "cacheWrite5m"
  | "cacheWrite1h"
  | "output"
  | "requests"
  | "batch";

export const MAPPING_FIELDS: { field: MappingField; label: string; required: boolean }[] = [
  { field: "date", label: "Date (one day per row)", required: true },
  { field: "model", label: "Model", required: true },
  { field: "apiKey", label: "API key or job name", required: false },
  { field: "workspace", label: "Workspace or project", required: false },
  { field: "uncachedInput", label: "Input tokens, not counting cache reads or writes", required: true },
  { field: "cacheRead", label: "Cache read tokens", required: false },
  { field: "cacheWrite5m", label: "Cache write tokens (5-minute)", required: false },
  { field: "cacheWrite1h", label: "Cache write tokens (1-hour)", required: false },
  { field: "output", label: "Output tokens", required: true },
  { field: "requests", label: "Request count", required: false },
  { field: "batch", label: "Batch flag (true or false)", required: false },
];

/** A confirmed mapping: each field to a header in the file, plus the provider. */
export type ColumnMapping = {
  provider: Provider;
  columns: Partial<Record<MappingField, string>>;
};

const HINTS: Record<MappingField, RegExp> = {
  date: /^(date|day|usage_?date|start_?time|timestamp)/i,
  model: /model/i,
  apiKey: /(api.?key|key.?name|key)/i,
  workspace: /(workspace|project)/i,
  uncachedInput: /(uncached|no.?cache|^input.?tokens$|^input$|prompt.?tokens)/i,
  cacheRead: /(cache.?read|cached)/i,
  cacheWrite5m: /(cache.?(write|creation)(.?5m)?)/i,
  cacheWrite1h: /(cache.?(write|creation).?1h)/i,
  output: /(output|completion)/i,
  requests: /(requests|request.?count|num.?)/i,
  batch: /batch/i,
};

/** Best guesses for the mapping screen. Each header is used at most once. */
export function guessMapping(headers: readonly string[]): Partial<Record<MappingField, string>> {
  const used = new Set<string>();
  const out: Partial<Record<MappingField, string>> = {};
  // Specific fields first, so "cache write 1h" isn't taken by the 5-minute guess.
  const order: MappingField[] = [
    "cacheWrite1h",
    "cacheWrite5m",
    "cacheRead",
    "uncachedInput",
    "output",
    "date",
    "model",
    "requests",
    "batch",
    "workspace",
    "apiKey",
  ];
  for (const field of order) {
    const hit = headers.find((h) => !used.has(h) && HINTS[field].test(h.trim()));
    if (hit !== undefined) {
      out[field] = hit;
      used.add(hit);
    }
  }
  return out;
}

export function guessProvider(models: readonly string[]): Provider | null {
  if (models.some((m) => /claude/i.test(m))) return "anthropic";
  if (models.some((m) => /^(gpt|o\d)/i.test(m))) return "openai";
  return null;
}

export function missingRequired(mapping: ColumnMapping): MappingField[] {
  return MAPPING_FIELDS.filter((f) => f.required && !mapping.columns[f.field]).map((f) => f.field);
}

const TOKEN_FIELDS: [MappingField, TokenClass][] = [
  ["uncachedInput", cls.input()],
  ["cacheRead", cls.read()],
  ["cacheWrite5m", cls.write("5m")],
  ["cacheWrite1h", cls.write("1h")],
  ["output", cls.output()],
];

/** Builds an adapter from a confirmed mapping. It is never in the registry. */
export function mappedAdapter(mapping: ColumnMapping): FormatAdapter {
  const col = (f: MappingField) => mapping.columns[f] ?? null;
  const tokenColumns = TOKEN_FIELDS.map(([f]) => col(f)).filter((c): c is string => c !== null);
  const requestsCol = col("requests");
  return {
    id: "mapped-usage",
    kind: "usage",
    provider: mapping.provider,
    label: "Usage file read with a column mapping you confirmed",
    required: Object.values(mapping.columns).filter((c): c is string => typeof c === "string"),
    optional: [],
    fixtures: [],
    dateColumn: col("date"),
    countColumns: requestsCol ? [...tokenColumns, requestsCol] : tokenColumns,
    amountColumns: [],
    toFacts(row, ctx): FactResult {
      const reject = (reason: Extract<FactResult, { kind: "rejected" }>["reason"]): FactResult => ({
        kind: "rejected",
        reason,
        tokens: looseTokens(row, ctx, tokenColumns),
      });
      const dateCol = col("date");
      const parsed = dateCol ? ctx.date(row.get(dateCol)) : null;
      if (!parsed) return reject("bad-date");
      const tokens: UsageFact["tokens"] = [];
      for (const [field, c] of TOKEN_FIELDS) {
        const name = col(field);
        if (!name) continue;
        const n = readCount(row, ctx, name);
        if (!n.ok) return reject(n.reason);
        tokens.push({ ...c, count: n.value });
      }
      let requests: number | null = null;
      if (requestsCol) {
        const r = readCount(row, ctx, requestsCol);
        if (!r.ok) return reject(r.reason);
        requests = r.value;
      }
      const modelCol = col("model");
      const model = modelCol ? cell(row, modelCol) : null;
      if (model === null) {
        if (tokens.every((t) => t.count === 0)) return { kind: "coverage", date: parsed.date.toString() };
        return reject("missing-model");
      }
      const unknownValues: string[] = [];
      let serviceTier: ServiceTier = "standard";
      const batchCol = col("batch");
      if (batchCol) {
        const v = (cell(row, batchCol) ?? "").toLowerCase();
        if (["true", "yes", "1", "batch"].includes(v)) serviceTier = "batch";
        else if (!["false", "no", "0", "", "standard", "default"].includes(v)) {
          serviceTier = "unknown";
          unknownValues.push(`${batchCol}=${v}`);
        }
      }
      const keyCol = col("apiKey");
      const wsCol = col("workspace");
      return {
        kind: "usage",
        fact: {
          date: parsed.date,
          hour: parsed.hour,
          provider: mapping.provider,
          account: mapping.provider,
          workspace: wsCol ? cell(row, wsCol) : null,
          apiKey: keyCol ? cell(row, keyCol) : null,
          model: ctx.prices.idForName(model) ?? model.toLowerCase(),
          serviceTier,
          contextWindow: null,
          speed: null,
          inferenceGeo: null,
          tokens,
          requests,
          webSearches: 0,
          unknownValues,
        },
      };
    },
  };
}

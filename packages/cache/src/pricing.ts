// Kept in sync with packages/engine/src/pricing/prices.json (verified by test and `npm run sync-prices`)
// so @inferencache/cache works standalone when installed via npx.
// Gemini API list prices live in gemini-prices.json for Antigravity subscription valuation.
import { readFileSync } from "node:fs";
import type { Usage } from "./parse.ts";

interface PricePeriod {
  effectiveFrom: string | null;
  perMTok: Record<string, number>;
}
interface ModelEntry {
  id: string;
  prices: PricePeriod[];
}

function loadPriceTable(filename: string): ModelEntry[] {
  const raw = readFileSync(new URL(filename, import.meta.url), "utf8");
  return (JSON.parse(raw) as { models: ModelEntry[] }).models;
}

const models: ModelEntry[] = [
  ...loadPriceTable("./prices.json"),
  ...loadPriceTable("./gemini-prices.json"),
];

/** The table entry for a model id as the API reports it, matching the longest table id it starts with
 * (`claude-opus-5-5-20261101` → `claude-opus-5-5`, `gpt-5.4-mini-2026-03-01` → `gpt-5.4-mini`,
 * `gemini-4-neon-high` → `gemini-4-neon`). */
export function findModel(model: string | null): ModelEntry | null {
  if (!model) return null;
  const id = model.toLowerCase().replace(/^(anthropic|openai|google|models)[./:]/, "").replace(/\[.*\]$/, "");
  let best: ModelEntry | null = null;
  for (const entry of models) {
    const matches = id === entry.id || id.startsWith(`${entry.id}-`);
    if (matches && (!best || entry.id.length > best.id.length)) best = entry;
  }
  return best;
}

function periodAt(entry: ModelEntry, at: Date): PricePeriod | null {
  let current: PricePeriod | null = null;
  for (const period of entry.prices) {
    if (period.effectiveFrom === null || new Date(period.effectiveFrom) <= at) current = period;
  }
  return current;
}

/** Dollars billed for one request at standard-tier prices, or null when the model is not in the table. */
export function costUsd(model: string | null, usage: Usage, at: Date = new Date()): number | null {
  const entry = findModel(model);
  const period = entry ? periodAt(entry, at) : null;
  if (!period) return null;
  const p = period.perMTok;
  const input = p["input:text:none:-"];
  const output = p["output:text:none:-"];
  if (input === undefined || output === undefined) return null;
  const read = p["input:text:read:-"] ?? input;
  const write5m = p["input:text:write:5m"] ?? input;
  const write1h = p["input:text:write:1h"] ?? write5m;
  const dollars =
    usage.input * input + usage.output * output + usage.cacheRead * read + usage.cacheWrite5m * write5m + usage.cacheWrite1h * write1h;
  return dollars / 1_000_000;
}

// Zod schemas for facts (section 4.4). Rows are checked cell by cell as they stream (dates,
// counts, documented values), and every aggregated fact is validated against these schemas
// before the engine sees it, so a bug in an adapter can't hand the engine a malformed fact.
// Validation runs on aggregated facts rather than on each row, which keeps a 1-million-row
// file well inside the time budget (DECISIONS.md).

import { Temporal } from "temporal-polyfill";
import * as z from "zod/mini";

const plainDate = z.custom<Temporal.PlainDate>((v) => v instanceof Temporal.PlainDate, {
  message: "date must be a Temporal.PlainDate",
});

const count = z.number().check(z.gte(0), z.refine((n) => Number.isSafeInteger(n), "count must be a safe integer"));

export const TokenCountSchema = z.object({
  direction: z.enum(["input", "output"]),
  modality: z.enum(["text", "audio", "image"]),
  cache: z.enum(["none", "read", "write"]),
  cacheTtl: z.nullable(z.enum(["5m", "1h", "30m", "12h"])),
  count,
});

const tier = z.enum(["standard", "batch", "priority", "priority_on_demand", "flex", "flex_discount", "scale", "unknown"]);

export const UsageFactSchema = z.object({
  date: plainDate,
  hour: z.nullable(z.number().check(z.int(), z.gte(0), z.lte(23))),
  provider: z.enum(["anthropic", "openai"]),
  account: z.string(),
  workspace: z.nullable(z.string()),
  apiKey: z.nullable(z.string()),
  model: z.string().check(z.minLength(1)),
  serviceTier: tier,
  contextWindow: z.nullable(z.enum(["0-200k", "200k-1M"])),
  speed: z.nullable(z.enum(["standard", "fast"])),
  inferenceGeo: z.nullable(z.string()),
  tokens: z.array(TokenCountSchema),
  requests: z.nullable(count),
  webSearches: count,
  unknownValues: z.array(z.string()),
});

export const CostFactSchema = z.object({
  date: plainDate,
  provider: z.enum(["anthropic", "openai"]),
  account: z.string(),
  accountName: z.nullable(z.string()),
  workspace: z.nullable(z.string()),
  apiKey: z.nullable(z.string()),
  model: z.nullable(z.string()),
  serviceTier: z.nullable(tier),
  contextWindow: z.nullable(z.enum(["0-200k", "200k-1M"])),
  speed: z.nullable(z.enum(["standard", "fast"])),
  inferenceGeo: z.nullable(z.string()),
  tokenClass: z.nullable(
    z.object({
      direction: z.enum(["input", "output"]),
      modality: z.enum(["text", "audio", "image"]),
      cache: z.enum(["none", "read", "write"]),
      cacheTtl: z.nullable(z.enum(["5m", "1h", "30m", "12h"])),
    }),
  ),
  quantity: z.nullable(count),
  costType: z.enum(["tokens", "web_search", "code_execution", "session_usage", "unknown"]),
  amountUsd: z.number().check(z.refine((n) => Number.isFinite(n), "amount must be finite")),
  unknownValues: z.array(z.string()),
});

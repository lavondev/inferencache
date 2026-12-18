// Section 8: the report contract. The UI, the PDF, the email and the database all read this
// one shape. Exported as JSON Schema with z.toJSONSchema().

import * as z from "zod/mini";

const Usd = z.number();
const IsoDate = z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/));

export const EvidenceSchema = z.object({
  metric: z.string(),
  value: z.union([z.number(), z.string(), z.boolean(), z.null()]),
});

export const CardSchema = z.object({
  id: z.string(),
  checkId: z.string(),
  kind: z.enum(["savings", "opportunity"]),
  jobId: z.string(),
  jobLabel: z.string(),
  model: z.nullable(z.string()),
  modelName: z.nullable(z.string()),
  target: z.nullable(z.string()),
  targetName: z.nullable(z.string()),
  /** Rounded to $10 with the largest-remainder method; cards add up to the answer exactly. */
  lowUsd: Usd,
  highUsd: Usd,
  rawLowUsd: Usd,
  rawHighUsd: Usd,
  confidence: z.enum(["Sure", "Likely", "Estimate"]),
  risk: z.enum(["Low risk", "Test first"]),
  title: z.string(),
  plain: z.string(),
  evidenceText: z.string(),
  evidence: z.array(EvidenceSchema),
  steps: z.array(z.string()),
  prompt: z.string(),
  /** Title of the card priced just before this one, so the same dollars aren't counted twice. */
  pricedAfter: z.nullable(z.string()),
  assumptions: z.array(z.string()),
});

export const QuestionSchema = z.object({
  id: z.string(),
  checkId: z.string(),
  /** "yes-no" questions take answers; "name" questions take a job name (labels). */
  answerType: z.enum(["yes-no", "name"]),
  jobId: z.string(),
  jobLabel: z.string(),
  question: z.string(),
  detail: z.string(),
  /** What a "yes" would be worth, priced after the counted savings. Null when unpriced. */
  lowUsd: z.nullable(Usd),
  highUsd: z.nullable(Usd),
  answer: z.nullable(z.enum(["yes", "no", "not-sure"])),
  evidence: z.array(EvidenceSchema),
  assumptions: z.array(z.string()),
});

export const ChangeSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  jobLabel: z.string(),
  text: z.string(),
  monthlyUsd: Usd,
});

export const CouldntCheckSchema = z.object({
  checkId: z.string(),
  title: z.string(),
  needs: z.array(z.string()),
  how: z.string(),
});

export const AssumptionSchema = z.object({
  id: z.string(),
  value: z.string(),
  source: z.string(),
  reason: z.string(),
  usedBy: z.array(z.string()),
});

export const AlertSchema = z.object({
  kind: z.enum(["unpriced", "workspace-filter", "reconciliation", "coverage", "notice"]),
  text: z.string(),
});

const ReconciliationSchema = z.object({
  status: z.enum(["no-billed-data", "nothing-to-compare", "match", "steady-ratio", "uneven"]),
  text: z.string(),
  grain: z.nullable(z.enum(["line-item", "day"])),
  ratio: z.nullable(z.number()),
  billedTotalUsd: Usd,
  lineItems: z.nullable(z.object({ total: z.number(), tokenExact: z.number(), dollarsWithinTolerance: z.number() })),
  days: z.array(
    z.object({
      date: IsoDate,
      listUsd: Usd,
      billedUsd: Usd,
      withinTolerance: z.nullable(z.boolean()),
      unpricedModels: z.array(z.string()),
    }),
  ),
  nonTokenCosts: z.array(z.object({ costType: z.string(), amountUsd: Usd })),
  billedWithoutUsage: z.array(z.object({ model: z.nullable(z.string()), amountUsd: Usd })),
  billedRateChecks: z.array(
    z.object({
      model: z.string(),
      tokenClass: z.string(),
      tier: z.string(),
      billedPerMTok: z.number(),
      listPerMTok: z.nullable(z.number()),
      equalsList: z.nullable(z.boolean()),
    }),
  ),
  flaggedModels: z.array(z.string()),
  priorityExcludedTokens: z.number(),
  unpricedBilledShare: z.number(),
});

export const FileSchema = z.object({
  name: z.string(),
  format: z.string(),
  label: z.string(),
  rows: z.number(),
  coverageRows: z.number(),
  rejected: z.record(z.string(), z.number()),
  periodStart: z.nullable(IsoDate),
  periodEnd: z.nullable(IsoDate),
  periodSource: z.string(),
  encoding: z.string(),
  delimiter: z.string(),
  dateFormat: z.nullable(z.string()),
  costGrain: z.nullable(z.string()),
  mappingConfirmed: z.boolean(),
  warnings: z.array(z.string()),
});

export const ReportSchema = z.object({
  schemaVersion: z.literal("2.0"),
  engineVersion: z.string(),
  priceTableVersion: z.string(),
  /** SHA-256 of the normalized facts, computed by the caller (Web Crypto is asynchronous). */
  inputFingerprint: z.nullable(z.string()),
  answers: z.record(z.string(), z.enum(["yes", "no", "not-sure"])),
  labels: z.record(z.string(), z.string()),
  status: z.enum(["ok", "no-usage", "cost-only"]),
  providers: z.array(z.enum(["anthropic", "openai"])),
  period: z.object({
    start: z.nullable(IsoDate),
    end: z.nullable(IsoDate),
    days: z.number(),
    source: z.string(),
    label: z.string(),
  }),
  answer: z.object({
    savingsUsd: Usd,
    savingsHighUsd: Usd,
    opportunitiesLowUsd: Usd,
    opportunitiesHighUsd: Usd,
    sentence: z.string(),
    lead: z.string(),
    rest: z.string(),
  }),
  /** Shown above the answer: unpriced spend over 10%, a possible workspace filter, gaps. */
  alerts: z.array(AlertSchema),
  spend: z.object({
    monthlyUsd: Usd,
    runRateMonthlyUsd: z.nullable(Usd),
    basis: z.enum(["billed", "list", "mixed", "none"]),
    jobs: z.number(),
    byModel: z.array(z.object({ model: z.string(), name: z.string(), monthlyUsd: Usd, share: z.number() })),
    byJob: z.array(
      z.object({
        jobId: z.string(),
        label: z.string(),
        monthlyUsd: Usd,
        runRateMonthlyUsd: z.nullable(Usd),
        showRunRate: z.boolean(),
      }),
    ),
  }),
  savings: z.array(CardSchema),
  opportunities: z.array(CardSchema),
  questions: z.array(QuestionSchema),
  changes: z.array(ChangeSchema),
  couldntCheck: z.array(CouldntCheckSchema),
  assumptions: z.array(AssumptionSchema),
  coverage: z.object({
    files: z.array(FileSchema),
    rows: z.number(),
    rejected: z.record(z.string(), z.number()),
    rejectedRows: z.number(),
    missingDays: z.array(IsoDate),
    duplicateDayRows: z.number(),
    unpriced: z.array(
      z.object({
        model: z.string(),
        name: z.string(),
        reason: z.string(),
        tokens: z.number(),
        tokenShare: z.number(),
        searches: z.number(),
      }),
    ),
    reconciliation: ReconciliationSchema,
    mappingConfirmed: z.boolean(),
    notices: z.array(z.string()),
  }),
});

export type Report = z.infer<typeof ReportSchema>;
export type Card = z.infer<typeof CardSchema>;
export type Question = z.infer<typeof QuestionSchema>;
export type Change = z.infer<typeof ChangeSchema>;

/** The report contract as JSON Schema, for the PDF, email and database consumers. */
export function reportJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(ReportSchema) as Record<string, unknown>;
}

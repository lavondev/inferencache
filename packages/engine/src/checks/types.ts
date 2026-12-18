// How a check is built (section 7.2) and what it returns (7.1).

import type { Fix } from "../cost/fixes";
import type { JobId, Slice } from "../cost/slices";
import type { Capability, Provider } from "../model/types";
import type { Pricer } from "../pricing/pricer";

export type FindingKind = "savings" | "opportunity" | "question" | "change";
export type Stage = "pricing-option" | "caching" | "model";
export const STAGE_ORDER: readonly Stage[] = ["pricing-option", "caching", "model"];

export type Confidence = "Sure" | "Likely" | "Estimate";
export type Risk = "Low risk" | "Test first";
export type Answer = "yes" | "no" | "not-sure";

/** Structured evidence. Wording is produced from it at the report step; tests check this. */
export type Evidence = { metric: string; value: number | string | boolean | null };

export type Finding = {
  /** Stable across runs, so answers can refer to it: `<check>:<job>[:<model>]`. */
  id: string;
  checkId: string;
  kind: FindingKind;
  stage: Stage;
  job: JobId;
  model: string | null;
  /** How the fix changes costs. Absent for questions with no dollars and for changes. */
  fix: Fix | null;
  evidence: Evidence[];
  /** Ids from checks/assumptions.ts. */
  assumptions: string[];
  confidence: Confidence;
  risk: Risk;
  /** For changes: what moved, in USD a month. */
  changeUsd?: number;
  /** For model fixes: the target model. */
  target?: string;
};

export type JobView = {
  id: JobId;
  provider: Provider;
  account: string;
  accountName: string | null;
  apiKey: string | null;
  workspace: string | null;
  /** The name shown in the report: a label from the customer, the key's name, or a short id. */
  label: string;
  /** True when the label is a real name (from the export or from the customer), not an id. */
  named: boolean;
  /** Words from the job's name, for the batch name signal. Empty when there is no name. */
  words: string[];
  slices: Slice[];
  /** Period-average cost scaled to a month. */
  monthlyUsd: number;
  /** Last 7 days scaled to a month; null when the period is shorter than 7 days. */
  runRateMonthlyUsd: number | null;
  /** Day → tokens over the period, unscaled. */
  dailyTokens: ReadonlyMap<string, number>;
  /** Day → cost, unscaled. */
  dailyCost: ReadonlyMap<string, number>;
  /** Hour → tokens, when hourly data exists. */
  hourlyTokens: ReadonlyMap<number, number> | null;
  /** Model → monthly requests, when the data has request counts. */
  requests: ReadonlyMap<string, number> | null;
  /** Model → day → [input tokens, requests]. */
  dailyInputPerRequest: ReadonlyMap<string, ReadonlyMap<string, [number, number]>> | null;
  /** Tokens on premium options, which have no price yet. */
  premium: { priority: number; fast: number; longContext: number };
};

export type CheckContext = {
  pricer: Pricer;
  capabilities: ReadonlySet<Capability>;
  answers: Readonly<Record<string, Answer>>;
  periodStart: string;
  periodEnd: string;
  periodDays: number;
  /** Models reconciliation flagged as uneven; their findings are capped at "Estimate". */
  flaggedModels: ReadonlySet<string>;
};

export type Check = {
  id: string;
  /** All of these capabilities are needed. */
  requires: Capability[];
  /** At least one of these is needed, when given. */
  requiresAny?: Capability[];
  stage: Stage;
  run(job: JobView, ctx: CheckContext): Finding[];
};

export type CouldntCheck = { checkId: string; needs: Capability[] };

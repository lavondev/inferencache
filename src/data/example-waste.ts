/**
 * The example audit's waste, in cents. The hero's audit and the waste map both read it, so their totals always agree.
 * The figures are an example, and the page says so.
 */

export type AgentId = "claude" | "codex" | "antigravity";
export type CauseId = "short" | "long" | "retries";

export interface Cause {
  id: CauseId;
  title: string;
  /** For narrow screens. */
  short: string;
  why: string;
  fix: string;
}

export const CAUSES: readonly Cause[] = [
  {
    id: "short",
    title: "Pauses over 5 minutes",
    short: "Short pauses",
    why: "The cache expired, so the whole context was stored again.",
    fix: "Batch your follow-ups while the cache is warm.",
  },
  {
    id: "long",
    title: "Pauses over an hour",
    short: "Long pauses",
    why: "Old threads were picked up again at full price.",
    fix: "Run /compact before you leave, or start fresh.",
  },
  {
    id: "retries",
    title: "Retry spirals",
    short: "Retries",
    why: "The same command failed three or more times in a row.",
    fix: "Step in at the third failure and fix the command.",
  },
];

export interface Flow {
  agent: AgentId;
  cause: CauseId;
  cents: number;
}

/** In reading order: by agent, then by cause. */
export const FLOWS: readonly Flow[] = [
  { agent: "claude", cause: "short", cents: 7128 },
  { agent: "claude", cause: "long", cents: 2620 },
  { agent: "codex", cause: "retries", cents: 2565 },
  { agent: "antigravity", cause: "short", cents: 790 },
  { agent: "antigravity", cause: "long", cents: 400 },
  { agent: "antigravity", cause: "retries", cents: 650 },
];

/** Cents wasted across the flows that match. */
export const wasted = (match: Partial<Pick<Flow, "agent" | "cause">> = {}) =>
  FLOWS.filter((f) => (!match.agent || f.agent === match.agent) && (!match.cause || f.cause === match.cause)).reduce(
    (sum, f) => sum + f.cents,
    0
  );

/** Each line on the map stands for about this much. */
export const CENTS_PER_LINE = 300;
export const lineCount = (cents: number) => Math.max(1, Math.round(cents / CENTS_PER_LINE));

export const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

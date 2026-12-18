import { classify, summarize, type Classified, type Outcome, type Report, type TimelineUnit } from "./report.ts";
import type { RequestRow } from "./store.ts";

// What the dashboard page shows, worked out from logged rows. Kept apart from the pages themselves (dashboard.ts) so
// callers can compute dashboard snapshots without reading HTML/asset files.

/** The page lists the latest this many requests... */
const RECENT_LIMIT = 50;
/** ...and also gets the latest this many of each model, reason and verdict, so filtering the list finds some. */
const RECENT_PER_KIND = 20;
const QUESTION_CHARS = 240;

export interface RecentRequest {
  ts: number;
  provider: string;
  model: string | null;
  status: number;
  stream: boolean;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  outcome: Outcome;
  /** Why it could not be cached, when outcome is "ineligible". */
  reason: string | null;
  /** The start of the last user message, when text is stored. */
  question: string | null;
}

/** The periods the dashboard can show. Each ends now and is charted in whole hours, days or weeks. */
export const RANGES = {
  "24h": { label: "Last 24 hours", unit: "hour" },
  "7d": { label: "Last 7 days", unit: "day" },
  "30d": { label: "Last 30 days", unit: "day" },
  "3m": { label: "Last 3 months", unit: "week" },
} as const satisfies Record<string, { label: string; unit: TimelineUnit }>;
export type RangeKey = keyof typeof RANGES;
export const DEFAULT_RANGE: RangeKey = "7d";

export function parseRange(value: string | null | undefined): RangeKey {
  return value !== null && value !== undefined && Object.hasOwn(RANGES, value) ? (value as RangeKey) : DEFAULT_RANGE;
}

/** Where a range starts: the start of the hour 23 hours ago, or of the day 6, 29 or 90 days ago (13 whole weeks). */
export function rangeStart(key: RangeKey, now: Date): number {
  const d = new Date(now);
  if (key === "24h") {
    d.setMinutes(0, 0, 0);
    return d.getTime() - 23 * 3_600_000;
  }
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - { "7d": 6, "30d": 29, "3m": 90 }[key]);
  return d.getTime();
}

/** The headline numbers for one period, to compare a range with the one before it. */
export interface PeriodTotals {
  from: number;
  to: number;
  requests: number;
  eligible: number;
  costUsd: number;
  /** Exact and same-words repeats: the would-be hits in the headline. */
  hits: number;
  savedUsd: number;
  savedMs: number;
}

function periodTotals(classified: Classified[], from: number, to: number): PeriodTotals {
  const t: PeriodTotals = { from, to, requests: 0, eligible: 0, costUsd: 0, hits: 0, savedUsd: 0, savedMs: 0 };
  for (const { row, outcome } of classified) {
    if (row.ts < from || row.ts >= to) continue;
    t.requests++;
    t.costUsd += row.cost_usd ?? 0;
    if (outcome === "ineligible") continue;
    t.eligible++;
    if (outcome === "exact" || outcome === "normalized") {
      t.hits++;
      t.savedUsd += row.cost_usd ?? 0;
      t.savedMs += row.latency_ms;
    }
  }
  return t;
}

export interface DashboardData {
  mode: "shadow";
  /** True when the proxy itself serves the page, false for `inferencache dashboard`. */
  proxy: boolean;
  /** Whether the proxy stores prompt and answer text. Null when the page doesn't know (served by `inferencache dashboard`). */
  storeText: boolean | null;
  /** The address to point tools at, when the proxy serves the data. The page may be shown elsewhere (the site's /dashboard). */
  proxyUrl: string | null;
  db: string;
  /** The period shown. `report` and `recent` cover only it. */
  range: { key: RangeKey; label: string; unit: TimelineUnit; from: number; to: number };
  report: Report;
  /** The same length of time just before the range, for the changes shown beside each number. */
  previous: PeriodTotals;
  /** Every request in the log, whatever the range. Zero means nothing has gone through the proxy yet. */
  loggedRequests: number;
  /** The latest requests in the range, newest first. */
  recent: RecentRequest[];
}

export interface ServedBy {
  /** The proxy is serving the page, rather than `inferencache dashboard`. */
  proxy: boolean;
  /** The proxy's --hashes-only setting, inverted; unknown to `inferencache dashboard`. */
  storeText?: boolean;
  /** Where the proxy listens, e.g. http://localhost:8787. */
  proxyUrl?: string | null;
}

export function dashboardData(rows: RequestRow[], db: string, servedBy: ServedBy, now: Date = new Date(), rangeKey: RangeKey = DEFAULT_RANGE): DashboardData {
  // Repeats are found across the whole log: a request in the range repeats one from before it just as well.
  const allowText = servedBy.storeText !== false;
  const classified = classify(rows, { allowText });
  const { label, unit } = RANGES[rangeKey];
  const to = now.getTime();
  const from = rangeStart(rangeKey, now);
  const inRange = classified.filter(({ row }) => row.ts >= from && row.ts <= to);
  const chosen = new Set<Classified>(inRange.slice(-RECENT_LIMIT));
  const perKind = new Map<string, number>();
  for (let i = inRange.length - 1; i >= 0; i--) {
    const c = inRange[i]!;
    for (const kind of [`model ${c.row.model}`, `reason ${c.row.ineligible_reason}`, `outcome ${c.outcome}`]) {
      const n = perKind.get(kind) ?? 0;
      if (n >= RECENT_PER_KIND) continue;
      perKind.set(kind, n + 1);
      chosen.add(c);
    }
  }
  const recent = inRange
    .filter((c) => chosen.has(c))
    .reverse()
    .map(({ row, outcome }) => ({
      ts: row.ts,
      provider: row.provider,
      model: row.model,
      status: row.status,
      stream: row.stream === 1,
      latencyMs: row.latency_ms,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      costUsd: row.cost_usd,
      outcome,
      reason: row.ineligible_reason,
      question:
        !allowText || row.user_text === null
          ? null
          : row.user_text.length > QUESTION_CHARS
            ? `${row.user_text.slice(0, QUESTION_CHARS)}…`
            : row.user_text,
    }));
  return {
    mode: "shadow",
    proxy: servedBy.proxy,
    storeText: servedBy.storeText ?? null,
    proxyUrl: servedBy.proxyUrl ?? null,
    db,
    range: { key: rangeKey, label, unit, from, to },
    report: summarize(inRange, now, { from, to, unit }, { allowText }),
    previous: periodTotals(classified, from - (to - from), from),
    loggedRequests: rows.length,
    recent,
  };
}


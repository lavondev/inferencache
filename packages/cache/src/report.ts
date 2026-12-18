import { normalizeText } from "./keys.ts";
import type { RequestRow } from "./store.ts";

// What a cache would have done with the logged traffic. Each eligible request is checked in time order against
// the eligible requests before it, and counted once, at the strongest level it matches.

export interface Savings {
  hits: number;
  savedUsd: number;
  savedMs: number;
  /** Hits whose request had no price in the table, so savedUsd leaves them out. */
  unpriced: number;
}

export interface Report {
  generatedAt: string;
  firstTs: number | null;
  lastTs: number | null;
  days: number;
  totals: { requests: number; eligible: number; costUsd: number; unpricedRequests: number };
  byModel: Array<{ provider: string; model: string; requests: number; eligible: number; costUsd: number }>;
  ineligible: Array<{ reason: string; count: number }>;
  /** Same request body, same user. A plain exact-match cache gets these. */
  exact: Savings & { sameAnswer: number };
  /** Same question after lowercasing and dropping punctuation, in the same conversation and setup. */
  normalized: Savings;
  /** Questions that share most of their words with an earlier one: where the semantic layer (M1) would look.
   * Candidates only: nothing here says the earlier answer was right for them. */
  nearRepeats: Savings & { textAvailable: boolean };
  /** Spend and would-be savings per local hour (logs up to two days long) or per day, oldest first. For a chosen
   * window, per the window's unit and covering all of it. */
  timeline: { unit: TimelineUnit; buckets: TimelineBucket[] };
}

export type TimelineUnit = "hour" | "day" | "week";

/** A stretch of time to chart in fixed buckets, empty ones included. Weeks start on the window's first day. */
export interface TimelineWindow {
  from: number;
  to: number;
  unit: TimelineUnit;
}

export interface TimelineBucket {
  /** Start of the hour, day or week, in ms since the epoch. */
  start: number;
  requests: number;
  costUsd: number;
  exactUsd: number;
  normalizedUsd: number;
  nearUsd: number;
  exactHits: number;
  normalizedHits: number;
  nearHits: number;
}

const NEAR_THRESHOLD = 0.7;
const NEAR_MIN_WORDS = 3;
const NEAR_WINDOW = 200;
/** The timeline keeps at most this many hours or days, the latest ones. */
const MAX_BUCKETS = 366;

function words(text: string): Set<string> {
  return new Set(normalizeText(text).split(" ").filter(Boolean));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  const union = a.size + b.size - shared;
  return union === 0 ? 0 : shared / union;
}

const emptySavings = (): Savings => ({ hits: 0, savedUsd: 0, savedMs: 0, unpriced: 0 });

function addHit(s: Savings, row: RequestRow): void {
  s.hits++;
  s.savedMs += row.latency_ms;
  if (row.cost_usd === null) s.unpriced++;
  else s.savedUsd += row.cost_usd;
}

/** What a cache would have done with one logged request. */
export type Outcome = "exact" | "normalized" | "near" | "miss" | "ineligible";

export interface Classified {
  row: RequestRow;
  outcome: Outcome;
  /** For an exact repeat: whether the provider gave the same answer as the first time. */
  sameAnswer: boolean;
}

/** Labels every request with what a cache would have done, checking each against the eligible requests before it. */
export function classify(rows: RequestRow[], options: { allowText?: boolean } = {}): Classified[] {
  const allowText = options.allowText ?? true;
  const sorted = [...rows].sort((a, b) => a.ts - b.ts);
  const firstAnswer = new Map<string, string | null>();
  const seenNormalized = new Set<string>();
  const recentWords = new Map<string, Set<string>[]>();

  return sorted.map((row): Classified => {
    if (!row.eligible) return { row, outcome: "ineligible", sameAnswer: false };

    const group = `${row.partition_key}\n${row.context_key}`;
    const normKey = row.norm_key ? `${group}\n${row.norm_key}` : null;
    const rowWords = allowText && row.user_text ? words(row.user_text) : null;

    let outcome: Outcome = "miss";
    let sameAnswer = false;
    if (row.exact_key && firstAnswer.has(row.exact_key)) {
      outcome = "exact";
      sameAnswer = row.output_hash !== null && firstAnswer.get(row.exact_key) === row.output_hash;
    } else if (normKey && seenNormalized.has(normKey)) {
      outcome = "normalized";
    } else if (rowWords && rowWords.size >= NEAR_MIN_WORDS) {
      const earlier = recentWords.get(group) ?? [];
      if (earlier.some((w) => jaccard(w, rowWords) >= NEAR_THRESHOLD)) outcome = "near";
    }

    if (row.exact_key && !firstAnswer.has(row.exact_key)) firstAnswer.set(row.exact_key, row.output_hash);
    if (normKey) seenNormalized.add(normKey);
    if (rowWords && rowWords.size >= NEAR_MIN_WORDS) {
      const list = recentWords.get(group) ?? [];
      list.push(rowWords);
      if (list.length > NEAR_WINDOW) list.shift();
      recentWords.set(group, list);
    }
    return { row, outcome, sameAnswer };
  });
}

/** Start of the local hour or day that holds ts. */
function bucketStart(ts: number, unit: "hour" | "day"): number {
  const d = new Date(ts);
  if (unit === "day") d.setHours(0, 0, 0, 0);
  else d.setMinutes(0, 0, 0);
  return d.getTime();
}

function nextBucket(start: number, unit: TimelineUnit): number {
  if (unit === "hour") return start + 3_600_000;
  const d = new Date(start);
  d.setDate(d.getDate() + (unit === "week" ? 7 : 1));
  return d.getTime();
}

const emptyBucket = (start: number): TimelineBucket => ({ start, requests: 0, costUsd: 0, exactUsd: 0, normalizedUsd: 0, nearUsd: 0, exactHits: 0, normalizedHits: 0, nearHits: 0 });

function addToBucket(b: TimelineBucket, { row, outcome }: Classified): void {
  const cost = row.cost_usd ?? 0;
  b.requests++;
  b.costUsd += cost;
  if (outcome === "exact") {
    b.exactHits++;
    b.exactUsd += cost;
  } else if (outcome === "normalized") {
    b.normalizedHits++;
    b.normalizedUsd += cost;
  } else if (outcome === "near") {
    b.nearHits++;
    b.nearUsd += cost;
  }
}

function buildTimeline(classified: Classified[], firstTs: number | null, lastTs: number | null): Report["timeline"] {
  const unit = firstTs !== null && lastTs !== null && lastTs - firstTs > 2 * 86_400_000 ? "day" : "hour";
  if (firstTs === null || lastTs === null) return { unit, buckets: [] };
  const buckets = new Map<number, TimelineBucket>();
  for (let start = bucketStart(firstTs, unit); start <= lastTs; start = nextBucket(start, unit)) buckets.set(start, emptyBucket(start));
  for (const c of classified) {
    const b = buckets.get(bucketStart(c.row.ts, unit));
    if (b) addToBucket(b, c);
  }
  return { unit, buckets: [...buckets.values()].slice(-MAX_BUCKETS) };
}

/** Buckets covering the whole window, from the hour or day that holds its start. */
function windowTimeline(classified: Classified[], w: TimelineWindow): Report["timeline"] {
  const buckets: TimelineBucket[] = [];
  for (let start = bucketStart(w.from, w.unit === "hour" ? "hour" : "day"); start <= w.to && buckets.length < MAX_BUCKETS; start = nextBucket(start, w.unit)) {
    buckets.push(emptyBucket(start));
  }
  for (const c of classified) {
    if (c.row.ts < w.from || c.row.ts > w.to) continue;
    // The last bucket that starts at or before the request.
    let i = buckets.length - 1;
    while (i >= 0 && buckets[i]!.start > c.row.ts) i--;
    if (i >= 0) addToBucket(buckets[i]!, c);
  }
  return { unit: w.unit, buckets };
}

/** Totals a classified log. With a window, the timeline covers the window rather than the log's own span. */
export function summarize(
  classified: Classified[],
  now: Date = new Date(),
  window?: TimelineWindow,
  options: { allowText?: boolean } = {},
): Report {
  const allowText = options.allowText ?? true;
  const byModel = new Map<string, Report["byModel"][number]>();
  const ineligible = new Map<string, number>();
  const totals = { requests: 0, eligible: 0, costUsd: 0, unpricedRequests: 0 };

  const exact = { ...emptySavings(), sameAnswer: 0 };
  const normalized = emptySavings();
  const nearRepeats = { ...emptySavings(), textAvailable: false };

  for (const { row, outcome, sameAnswer } of classified) {
    totals.requests++;
    if (row.cost_usd === null) {
      if (row.endpoint !== "other" && row.status === 200) totals.unpricedRequests++;
    } else totals.costUsd += row.cost_usd;

    const modelKey = `${row.provider}\n${row.model ?? "(none)"}`;
    const m = byModel.get(modelKey) ?? { provider: row.provider, model: row.model ?? "(none)", requests: 0, eligible: 0, costUsd: 0 };
    m.requests++;
    m.costUsd += row.cost_usd ?? 0;
    byModel.set(modelKey, m);

    if (allowText && row.user_text !== null) nearRepeats.textAvailable = true;
    if (outcome === "ineligible") {
      const reason = row.ineligible_reason ?? "unknown";
      ineligible.set(reason, (ineligible.get(reason) ?? 0) + 1);
      continue;
    }
    totals.eligible++;
    m.eligible++;
    if (outcome === "exact") {
      addHit(exact, row);
      if (sameAnswer) exact.sameAnswer++;
    } else if (outcome === "normalized") addHit(normalized, row);
    else if (outcome === "near") addHit(nearRepeats, row);
  }

  const firstTs = classified[0]?.row.ts ?? null;
  const lastTs = classified.at(-1)?.row.ts ?? null;
  return {
    generatedAt: now.toISOString(),
    firstTs,
    lastTs,
    days: firstTs === null || lastTs === null ? 0 : (lastTs - firstTs) / 86_400_000,
    totals,
    byModel: [...byModel.values()].sort((a, b) => b.costUsd - a.costUsd || b.requests - a.requests),
    ineligible: [...ineligible.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    exact,
    normalized,
    nearRepeats,
    timeline: window ? windowTimeline(classified, window) : buildTimeline(classified, firstTs, lastTs),
  };
}

export function buildReport(rows: RequestRow[], now: Date = new Date()): Report {
  return summarize(classify(rows), now);
}

const usd = (n: number): string => `$${n < 1 ? n.toFixed(4) : n.toFixed(2)}`;
const pct = (part: number, whole: number): string => (whole === 0 ? "-" : `${((100 * part) / whole).toFixed(1)}%`);
const secs = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

export function formatReport(r: Report): string {
  const lines: string[] = [];
  const t = r.totals;
  lines.push("Inferencache shadow report: nothing was served from cache; these are what a cache would have done.");
  lines.push("");
  if (t.requests === 0) {
    lines.push("No requests logged yet. Point a client at the proxy and run some traffic through it.");
    return lines.join("\n");
  }
  const span = r.days < 1 ? `${(r.days * 24).toFixed(1)} hours` : `${r.days.toFixed(1)} days`;
  lines.push(`Requests   ${t.requests} over ${span}, ${usd(t.costUsd)} at list prices`);
  lines.push(`Cacheable  ${t.eligible} (${pct(t.eligible, t.requests)}) ended in a final text answer`);
  if (t.unpricedRequests > 0) lines.push(`Unpriced   ${t.unpricedRequests} requests used a model the price table does not have`);
  lines.push("");

  const row = (label: string, s: Savings, note = ""): void => {
    lines.push(
      `${label.padEnd(18)} ${String(s.hits).padStart(6)}  ${pct(s.hits, t.requests).padStart(6)} of requests  ${usd(s.savedUsd).padStart(9)}  ${secs(s.savedMs).padStart(8)} waiting${note}`,
    );
  };
  lines.push("Would-be hits        count            share      saved      time");
  row("Exact repeat", r.exact, r.exact.hits > 0 ? `  (same answer as the first time: ${pct(r.exact.sameAnswer, r.exact.hits)})` : "");
  row("Same words", r.normalized);
  if (r.nearRepeats.textAvailable) row("Near repeat*", r.nearRepeats);
  else lines.push("Near repeat*         n/a (text not stored: started with --hashes-only)");
  const sure = r.exact.hits + r.normalized.hits;
  lines.push("");
  lines.push(`Exact and same-words hits together: ${sure} (${pct(sure, t.requests)}), ${usd(r.exact.savedUsd + r.normalized.savedUsd)} of ${usd(t.costUsd)} (${pct(r.exact.savedUsd + r.normalized.savedUsd, t.costUsd)}).`);
  lines.push("* Near repeats share 70% or more of their words with an earlier question in the same conversation and setup.");
  lines.push("  They are candidates for the semantic layer, not proof the earlier answer fits.");

  if (r.ineligible.length > 0) {
    lines.push("");
    lines.push("Not cacheable");
    for (const { reason, count } of r.ineligible) lines.push(`  ${reason.padEnd(16)} ${String(count).padStart(6)}  ${pct(count, t.requests)}`);
  }
  lines.push("");
  lines.push("By model");
  for (const m of r.byModel.slice(0, 10)) {
    lines.push(`  ${`${m.provider}/${m.model}`.padEnd(40)} ${String(m.requests).padStart(6)} requests  ${String(m.eligible).padStart(6)} cacheable  ${usd(m.costUsd).padStart(9)}`);
  }
  return lines.join("\n");
}

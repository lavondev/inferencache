import { costUsd } from "../pricing.ts";
import type { Tool, UsageEvent } from "../usage.ts";

/** Minimum prior context tokens required before a lost prefix counts as a cache break. */
export const CACHE_BREAK_MIN_CTX = 20_000;

/** Default prompt-cache TTL cliff (5 minutes): gaps at or above this are idle TTL expirations unless extended TTL is active. */
export const IDLE_TTL_MS = 5 * 60_000;

/** Extended prompt-cache TTL cliff (1 hour): active when Claude Code writes ephemeral 1h cache blocks. */
export const IDLE_TTL_1H_MS = 60 * 60_000;

export type CacheBreakCause = "idle_ttl" | "shape_change" | "active_miss";

export interface CacheBreakEvent {
  tool: Tool;
  session: string;
  project: string;
  prevCtx: number;
  currCtx: number;
  lostTokens: number;
  extraUsd: number;
  gapMs: number;
  cause: CacheBreakCause;
  ts: number;
  ttlMs?: number;
  ttlEstimated?: boolean;
}

export interface CacheBreakCategory {
  count: number;
  costUsd: number;
  /** Tokens sent again at full price instead of read from the cache. */
  tokens: number;
}

export interface WorstCacheBreak {
  session: string;
  project: string;
  prevCtx: number;
  extraUsd: number;
  lostTokens: number;
  gapMs: number;
  cause: CacheBreakCause;
  ts: number;
  ttlMs: number;
  ttlEstimated: boolean;
}

export interface CacheForensicsSummary {
  tool: Tool;
  breaks: number;
  extraUsd: number;
  /** Tokens sent again at full price across all breaks. */
  extraTokens: number;
  idleTtl: CacheBreakCategory;
  idleTtl5m: CacheBreakCategory;
  idleTtl1h: CacheBreakCategory;
  shapeChange: CacheBreakCategory;
  activeMiss: CacheBreakCategory;
  ttlEstimated: boolean;
  medianGapMs: number | null;
  p90GapMs: number | null;
  worstBreak: WorstCacheBreak | null;
}

/** Total prompt tokens carried on a turn (uncached input + cache read + cache writes). */
export const contextTokens = (e: UsageEvent): number =>
  e.usage.input + e.usage.cacheRead + e.usage.cacheWrite5m + e.usage.cacheWrite1h;

/** True when the tool does not log explicit prompt-cache TTL buckets on disk (Codex and Antigravity). */
export function isEstimatedTtlTool(tool: Tool): boolean {
  return tool !== "claude";
}

/**
 * Infers the active prompt-cache TTL in ms after observing `event`.
 * Claude Code logs explicit 5m vs 1h cache-creation buckets; pure cache-read turns preserve `activeTtlMs`.
 */
export function inferSessionTtlMs(event: UsageEvent, activeTtlMs: number = IDLE_TTL_MS): number {
  if (event.tool === "claude") {
    if (event.usage.cacheWrite1h > 0 && event.usage.cacheWrite1h >= event.usage.cacheWrite5m) {
      return IDLE_TTL_1H_MS;
    }
    if (event.usage.cacheWrite5m > 0 && event.usage.cacheWrite1h === 0) {
      return IDLE_TTL_MS;
    }
    return activeTtlMs;
  }
  return IDLE_TTL_MS;
}

/** Extra API cost paid on `curr` because `lostCached` prompt tokens missed the prompt cache. */
export function cacheBreakExtraUsd(curr: UsageEvent, lostCached: number): number {
  if (curr.valueUsd === null || lostCached <= 0) return 0;
  let rem = lostCached;
  const take1h = Math.min(rem, curr.usage.cacheWrite1h);
  rem -= take1h;
  const take5m = Math.min(rem, curr.usage.cacheWrite5m);
  rem -= take5m;
  const takeIn = Math.min(rem, curr.usage.input);
  const moved = take1h + take5m + takeIn;
  if (moved <= 0) return 0;
  const hypothetical = costUsd(
    curr.model,
    {
      input: curr.usage.input - takeIn,
      output: curr.usage.output,
      cacheRead: curr.usage.cacheRead + moved,
      cacheWrite5m: curr.usage.cacheWrite5m - take5m,
      cacheWrite1h: curr.usage.cacheWrite1h - take1h,
    },
    new Date(curr.ts),
  );
  if (hypothetical === null) return 0;
  return Math.max(0, curr.valueUsd - hypothetical);
}

/** Classifies a warm->cold cache break into idle TTL expiry, prefix/shape change, or active miss. */
export function classifyCacheBreak(
  prev: UsageEvent,
  curr: UsageEvent,
  gapMs: number,
  ttlMs: number = inferSessionTtlMs(prev),
): CacheBreakCause {
  if (gapMs >= ttlMs) return "idle_ttl";
  if (prev.shapeHash && curr.shapeHash && prev.shapeHash !== curr.shapeHash) return "shape_change";
  return "active_miss";
}

/**
 * Detects whether consecutive same-session turns `(prev, curr)` represent a warm->cold cache break.
 * Excludes cold->cold retries (`prev.cacheRead < 0.5 * prevCtx`) and compactions/resets (`currCtx < 0.6 * prevCtx`).
 */
export function detectWarmCacheBreak(
  prev: UsageEvent,
  curr: UsageEvent,
  project: string,
  activeTtlMs?: number,
): CacheBreakEvent | null {
  if (prev.model === null || prev.model !== curr.model) return null;
  const prevCtx = contextTokens(prev);
  if (prevCtx < CACHE_BREAK_MIN_CTX) return null;
  if (prev.usage.cacheRead < prevCtx * 0.5) return null;
  const currCtx = contextTokens(curr);
  if (currCtx < prevCtx * 0.6) return null;
  const uncached = curr.usage.input + curr.usage.cacheWrite5m + curr.usage.cacheWrite1h;
  if (curr.usage.cacheRead >= prevCtx * 0.5 || uncached < prevCtx * 0.5) return null;

  const lostTokens = Math.min(prevCtx - curr.usage.cacheRead, uncached);
  const extraUsd = cacheBreakExtraUsd(curr, lostTokens);
  const gapMs = Math.max(0, curr.ts - prev.ts);
  const ttlMs = inferSessionTtlMs(prev, activeTtlMs ?? IDLE_TTL_MS);
  return {
    tool: curr.tool,
    session: curr.session,
    project,
    prevCtx,
    currCtx,
    lostTokens,
    extraUsd,
    gapMs,
    cause: classifyCacheBreak(prev, curr, gapMs, ttlMs),
    ts: curr.ts,
    ttlMs,
    ttlEstimated: isEstimatedTtlTool(curr.tool),
  };
}

/** Nearest-rank percentile on a non-empty ascending array (matches packages/bench/src/stats.ts). */
function percentile(sorted: readonly number[], p: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}

/** Aggregates classified warm->cold cache breaks for one tool into a forensics summary. */
export function summarizeCacheForensics(tool: Tool, breaks: readonly CacheBreakEvent[]): CacheForensicsSummary {
  const idleTtl: CacheBreakCategory = { count: 0, costUsd: 0, tokens: 0 };
  const idleTtl5m: CacheBreakCategory = { count: 0, costUsd: 0, tokens: 0 };
  const idleTtl1h: CacheBreakCategory = { count: 0, costUsd: 0, tokens: 0 };
  const shapeChange: CacheBreakCategory = { count: 0, costUsd: 0, tokens: 0 };
  const activeMiss: CacheBreakCategory = { count: 0, costUsd: 0, tokens: 0 };
  const ttlEstimated = isEstimatedTtlTool(tool);
  let extraUsd = 0;
  let extraTokens = 0;
  let worst: CacheBreakEvent | null = null;
  const gaps: number[] = [];

  for (const b of breaks) {
    extraUsd += b.extraUsd;
    extraTokens += b.lostTokens;
    gaps.push(b.gapMs);
    if (b.cause === "idle_ttl") {
      idleTtl.count++;
      idleTtl.costUsd += b.extraUsd;
      idleTtl.tokens += b.lostTokens;
      const ttlBucket = (b.ttlMs ?? IDLE_TTL_MS) >= IDLE_TTL_1H_MS ? idleTtl1h : idleTtl5m;
      ttlBucket.count++;
      ttlBucket.costUsd += b.extraUsd;
      ttlBucket.tokens += b.lostTokens;
    } else if (b.cause === "shape_change") {
      shapeChange.count++;
      shapeChange.costUsd += b.extraUsd;
      shapeChange.tokens += b.lostTokens;
    } else {
      activeMiss.count++;
      activeMiss.costUsd += b.extraUsd;
      activeMiss.tokens += b.lostTokens;
    }
    if (!worst || b.extraUsd > worst.extraUsd || (b.extraUsd === worst.extraUsd && b.prevCtx > worst.prevCtx)) {
      worst = b;
    }
  }

  gaps.sort((a, b) => a - b);
  const mid = gaps.length >> 1;
  const medianGapMs = gaps.length === 0 ? null : gaps.length % 2 === 1 ? gaps[mid]! : (gaps[mid - 1]! + gaps[mid]!) / 2;
  const p90GapMs = gaps.length === 0 ? null : percentile(gaps, 90);

  return {
    tool,
    breaks: breaks.length,
    extraUsd,
    extraTokens,
    idleTtl,
    idleTtl5m,
    idleTtl1h,
    shapeChange,
    activeMiss,
    ttlEstimated,
    medianGapMs,
    p90GapMs,
    worstBreak: worst
      ? {
          session: worst.session,
          project: worst.project,
          prevCtx: worst.prevCtx,
          extraUsd: worst.extraUsd,
          lostTokens: worst.lostTokens,
          gapMs: worst.gapMs,
          cause: worst.cause,
          ts: worst.ts,
          ttlMs: worst.ttlMs ?? IDLE_TTL_MS,
          ttlEstimated: worst.ttlEstimated ?? ttlEstimated,
        }
      : null,
  };
}

/** Computes per-tool cache-break forensics directly from a flat list of usage events. */
export function analyzeCacheForensics(
  events: readonly UsageEvent[],
  short: (path: string) => string = (p) => p,
): CacheForensicsSummary[] {
  const bySession = new Map<string, UsageEvent[]>();
  const toolsSeen = new Set<Tool>();
  for (const e of events) {
    toolsSeen.add(e.tool);
    const key = `${e.tool}\0${e.session}`;
    const list = bySession.get(key);
    if (list) list.push(e);
    else bySession.set(key, [e]);
  }
  const breaksByTool = new Map<Tool, CacheBreakEvent[]>();
  for (const list of bySession.values()) {
    list.sort((a, b) => a.ts - b.ts);
    const first = list[0]!;
    const project = first.project === null ? "(unknown folder)" : short(first.project);
    let activeTtlMs = inferSessionTtlMs(first, IDLE_TTL_MS);
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1]!;
      const curr = list[i]!;
      const brk = detectWarmCacheBreak(prev, curr, project, activeTtlMs);
      const priorTtlMs = contextTokens(curr) < contextTokens(prev) * 0.6 ? IDLE_TTL_MS : activeTtlMs;
      activeTtlMs = inferSessionTtlMs(curr, priorTtlMs);
      if (!brk) continue;
      const toolBreaks = breaksByTool.get(first.tool);
      if (toolBreaks) toolBreaks.push(brk);
      else breaksByTool.set(first.tool, [brk]);
    }
  }
  return [...toolsSeen].map((tool) => summarizeCacheForensics(tool, breaksByTool.get(tool) ?? []));
}

/** Formats the idle-TTL label for CLI and insight evidence, reflecting 5m vs 1h vs estimated TTLs. */
export function formatIdleTtlLabel(
  cf: Pick<CacheForensicsSummary, "idleTtl5m" | "idleTtl1h" | "ttlEstimated">,
): string {
  if (cf.ttlEstimated) return "idle ≥5m (est.)";
  if (cf.idleTtl1h.count > 0 && cf.idleTtl5m.count > 0) return "idle ≥5m/1h";
  if (cf.idleTtl1h.count > 0) return "idle ≥1h";
  return "idle ≥5m";
}

/** Formats a millisecond gap for terminal output and finding evidence (e.g., "45s", "5.5m", "12m", "1.5h"). */
export function formatGap(ms: number): string {
  if (ms < 59_500) return `${Math.round(Math.max(0, ms) / 1000)}s`;
  if (ms < 3_570_000) {
    const mins = ms / 60_000;
    return `${mins < 10 ? mins.toFixed(1).replace(/\.0$/, "") : Math.round(mins)}m`;
  }
  const hrs = ms / 3_600_000;
  return `${hrs < 10 ? hrs.toFixed(1).replace(/\.0$/, "") : Math.round(hrs)}h`;
}

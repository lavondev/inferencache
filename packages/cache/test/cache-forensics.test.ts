import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  analyzeCacheForensics,
  CACHE_BREAK_MIN_CTX,
  classifyCacheBreak,
  detectWarmCacheBreak,
  formatGap,
  formatIdleTtlLabel,
  IDLE_TTL_1H_MS,
  IDLE_TTL_MS,
  inferSessionTtlMs,
  isEstimatedTtlTool,
  summarizeCacheForensics,
} from "../src/diagnostics/cache-forensics.ts";
import { costUsd } from "../src/pricing.ts";
import type { Usage } from "../src/parse.ts";
import { formatUsage, summarizeUsage, UsageReader, type LogSources, type Tool, type UsageEvent, type UsageLog } from "../src/usage.ts";

const SEC = 1_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = new Date(2026, 11, 10, 12, 0, 0, 0);
const atIso = (msBefore: number): string => new Date(NOW.getTime() - msBefore).toISOString();

function makeEvent(
  tool: Tool,
  msBefore: number,
  usage: Partial<Usage>,
  extra: Partial<UsageEvent> = {},
): UsageEvent {
  const ts = NOW.getTime() - msBefore;
  const model =
    extra.model !== undefined
      ? extra.model
      : tool === "claude"
        ? "claude-opus-5-5"
        : tool === "codex"
          ? "gpt-5.4"
          : "gemini-4-neon-high";
  const fullUsage: Usage = {
    input: usage.input ?? 0,
    output: usage.output ?? 1_000,
    cacheRead: usage.cacheRead ?? 0,
    cacheWrite5m: usage.cacheWrite5m ?? 0,
    cacheWrite1h: usage.cacheWrite1h ?? 0,
  };
  return {
    tool,
    ts,
    model,
    usage: fullUsage,
    valueUsd: extra.valueUsd !== undefined ? extra.valueUsd : costUsd(model, fullUsage, new Date(ts)),
    session: extra.session ?? "sess-1",
    project: extra.project !== undefined ? extra.project : "/home/me/proj",
    ...(extra.shapeHash !== undefined ? { shapeHash: extra.shapeHash } : {}),
  };
}

describe("cache-forensics detection (F-07 refinement & F-11)", () => {
  it("requires a warm->cold transition and excludes cold->cold retries", () => {
    // Exactly 50% cached on prev (30k / 60k) -> warm, followed by cold -> counts as break.
    const warmEdge = makeEvent("antigravity", 10 * MIN, { input: 30_000, cacheRead: 30_000 });
    const coldAfterEdge = makeEvent("antigravity", 2 * MIN, { input: 65_000, cacheRead: 0 });
    expect(detectWarmCacheBreak(warmEdge, coldAfterEdge, "~/proj")).not.toBeNull();

    // Just under 50% cached on prev (29_999 / 60_000) -> cold->cold -> excluded.
    const coldEdge = makeEvent("antigravity", 10 * MIN, { input: 30_001, cacheRead: 29_999 });
    expect(detectWarmCacheBreak(coldEdge, coldAfterEdge, "~/proj")).toBeNull();

    // Sequence of 8 consecutive cold->cold Antigravity turns above 20k (INS-003 pattern) -> 0 breaks.
    const coldChain = Array.from({ length: 8 }, (_, i) =>
      makeEvent("antigravity", (20 - i * 2) * MIN, { input: 50_000 + i * 5_000, cacheRead: 5_000 }),
    );
    const [summary] = analyzeCacheForensics(coldChain);
    expect(summary).toEqual({
      tool: "antigravity",
      breaks: 0,
      extraUsd: 0,
      extraTokens: 0,
      idleTtl: { count: 0, costUsd: 0, tokens: 0 },
      idleTtl5m: { count: 0, costUsd: 0, tokens: 0 },
      idleTtl1h: { count: 0, costUsd: 0, tokens: 0 },
      shapeChange: { count: 0, costUsd: 0, tokens: 0 },
      activeMiss: { count: 0, costUsd: 0, tokens: 0 },
      ttlEstimated: true,
      medianGapMs: null,
      p90GapMs: null,
      worstBreak: null,
    });
  });

  it("excludes small context, /compact resets, model switches, and soft partial hits", () => {
    const small = makeEvent("claude", 20 * MIN, { input: 1_000, cacheRead: 18_999 });
    const afterSmall = makeEvent("claude", 10 * MIN, { input: 500, cacheWrite5m: 20_000, cacheRead: 0 });
    expect(detectWarmCacheBreak(small, afterSmall, "~/proj")).toBeNull();

    const warm = makeEvent("claude", 20 * MIN, { input: 2_000, cacheRead: 98_000 });
    // Compacted below 60% of 100k (59k < 60k).
    const compacted = makeEvent("claude", 10 * MIN, { input: 1_000, cacheWrite5m: 58_000, cacheRead: 0 });
    expect(detectWarmCacheBreak(warm, compacted, "~/proj")).toBeNull();

    // Model switched.
    const switched = makeEvent("claude", 10 * MIN, { input: 2_000, cacheWrite5m: 100_000 }, { model: "claude-sonnet-5-5" });
    expect(detectWarmCacheBreak(warm, switched, "~/proj")).toBeNull();

    // Still mostly warm (50k cached >= 0.5 * 100k).
    const partialHit = makeEvent("claude", 10 * MIN, { input: 55_000, cacheRead: 50_000 });
    expect(detectWarmCacheBreak(warm, partialHit, "~/proj")).toBeNull();

    // Cross-session events must not be paired together.
    const sA = makeEvent("claude", 20 * MIN, { input: 2_000, cacheRead: 98_000 }, { session: "sess-a" });
    const sB = makeEvent("claude", 10 * MIN, { input: 2_000, cacheWrite5m: 100_000 }, { session: "sess-b" });
    expect(analyzeCacheForensics([sA, sB]).every((s) => s.breaks === 0)).toBe(true);
  });

  it("classifies idle_ttl (>=5m), shape_change (<5m & shapeHash diff), and active_miss (<5m otherwise)", () => {
    const prev = makeEvent("claude", 10 * MIN, { input: 2_000, cacheRead: 98_000 }, { shapeHash: "h1" });
    const currDiff = makeEvent("claude", 10 * MIN, { input: 2_000, cacheWrite5m: 100_000 }, { shapeHash: "h2" });
    const currSame = makeEvent("claude", 10 * MIN, { input: 2_000, cacheWrite5m: 100_000 }, { shapeHash: "h1" });
    const currNoHash = makeEvent("claude", 10 * MIN, { input: 2_000, cacheWrite5m: 100_000 });

    // Exact 5-minute cliff triggers idle_ttl even when shapeHash also changed.
    expect(CACHE_BREAK_MIN_CTX).toBe(20_000);
    expect(IDLE_TTL_MS).toBe(5 * MIN);
    expect(IDLE_TTL_1H_MS).toBe(60 * MIN);
    expect(classifyCacheBreak(prev, currDiff, IDLE_TTL_MS)).toBe("idle_ttl");
    expect(classifyCacheBreak(prev, currDiff, IDLE_TTL_MS - 1)).toBe("shape_change");
    expect(classifyCacheBreak(prev, currSame, IDLE_TTL_MS - 1)).toBe("active_miss");
    expect(classifyCacheBreak(prev, currNoHash, 60_000)).toBe("active_miss");
    expect(classifyCacheBreak(makeEvent("antigravity", 10 * MIN, { cacheRead: 50_000 }), currDiff, 60_000)).toBe("active_miss");

    // Direct classifyCacheBreak default ttlMs inference from prev's 1h write, plus explicit ttlMs override.
    const prev1h = makeEvent("claude", 40 * MIN, { cacheRead: 50_000, cacheWrite1h: 50_000 }, { shapeHash: "h1" });
    expect(classifyCacheBreak(prev1h, currDiff, 20 * MIN)).toBe("shape_change");
    expect(classifyCacheBreak(prev1h, currDiff, IDLE_TTL_1H_MS)).toBe("idle_ttl");
    expect(classifyCacheBreak(prev, currDiff, 20 * MIN, IDLE_TTL_1H_MS)).toBe("shape_change");
  });

  it("computes category totals, exact re-read costs, gap percentiles, and worstBreak tie-breaking", () => {
    // claude-opus-5-5: read $0.20/M, write5m $5.00/M (+$4.80/M), write1h $8.00/M (+$7.80/M).
    // Session 1 (unsorted input order to also test chronological sorting):
    // Break 1: shape_change at 2m gap, prevCtx=100k, write5m=100k -> lost=100k, extra=$0.48
    // Break 2: idle_ttl at 8m gap, prevCtx=100k, write1h=100k -> lost=100k, extra=$0.78
    // Break 3: active_miss at 1m gap, prevCtx=100k, write5m=100k -> lost=100k, extra=$0.48
    const events: UsageEvent[] = [
      makeEvent("claude", 30 * MIN, { input: 2_000, cacheRead: 98_000 }, { session: "s1", project: "/work/alpha", shapeHash: "h1" }),
      makeEvent("claude", 28 * MIN, { input: 5_000, cacheWrite5m: 100_000, cacheRead: 0 }, { session: "s1", project: "/work/alpha", shapeHash: "h2" }),
      makeEvent("claude", 25 * MIN, { input: 2_000, cacheRead: 98_000 }, { session: "s1", project: "/work/alpha", shapeHash: "h2" }),
      makeEvent("claude", 17 * MIN, { input: 5_000, cacheWrite1h: 100_000, cacheRead: 0 }, { session: "s1", project: "/work/alpha", shapeHash: "h2" }),
      makeEvent("claude", 15 * MIN, { input: 2_000, cacheRead: 98_000 }, { session: "s1", project: "/work/alpha", shapeHash: "h2" }),
      makeEvent("claude", 14 * MIN, { input: 5_000, cacheWrite5m: 100_000, cacheRead: 0 }, { session: "s1", project: "/work/alpha", shapeHash: "h2" }),
      // Session 2: Break 4: idle_ttl at 20m gap, prevCtx=200k, write5m=162.5k + cacheRead=37.5k -> lost=162.5k, extra=$0.78 (ties Break 2's $0.78, wins by prevCtx=200k)
      makeEvent("claude", 40 * MIN, { input: 10_000, cacheRead: 190_000 }, { session: "s2", project: null, shapeHash: "h1" }),
      makeEvent("claude", 20 * MIN, { input: 0, cacheWrite5m: 162_500, cacheRead: 37_500 }, { session: "s2", project: null, shapeHash: "h1" }),
    ].reverse();

    const [cf] = analyzeCacheForensics(events, (p) => p.replace("/work/", "~/"));
    expect(cf).toBeDefined();
    expect(cf!.tool).toBe("claude");
    expect(cf!.breaks).toBe(4);
    expect(cf!.idleTtl.count).toBe(2);
    expect(cf!.idleTtl.costUsd).toBeCloseTo(0.78 + 0.78, 8);
    expect(cf!.idleTtl5m).toEqual(cf!.idleTtl);
    expect(cf!.idleTtl1h).toEqual({ count: 0, costUsd: 0, tokens: 0 });
    expect(cf!.ttlEstimated).toBe(false);
    expect(cf!.shapeChange.count).toBe(1);
    expect(cf!.shapeChange.costUsd).toBeCloseTo(0.48, 8);
    expect(cf!.activeMiss.count).toBe(1);
    expect(cf!.activeMiss.costUsd).toBeCloseTo(0.48, 8);
    expect(cf!.extraUsd).toBeCloseTo(cf!.idleTtl.costUsd + cf!.shapeChange.costUsd + cf!.activeMiss.costUsd, 10);

    // Sorted gaps: [1m, 2m, 8m, 20m] -> median = (2m + 8m) / 2 = 5m, p90 = 20m
    expect(cf!.medianGapMs).toBe(5 * MIN);
    expect(cf!.p90GapMs).toBe(20 * MIN);

    // Worst break tie-breaker: both Break 2 and Break 4 cost $0.78, Break 4 has prevCtx=200k > 100k.
    expect(cf!.worstBreak).toEqual({
      session: "s2",
      project: "(unknown folder)",
      prevCtx: 200_000,
      extraUsd: cf!.worstBreak!.extraUsd,
      lostTokens: 162_500,
      gapMs: 20 * MIN,
      cause: "idle_ttl",
      ts: NOW.getTime() - 20 * MIN,
      ttlMs: IDLE_TTL_MS,
      ttlEstimated: false,
    });
    expect(cf!.worstBreak!.extraUsd).toBeCloseTo(0.78, 8);

    // Single-break median/p90 sanity check (and default ttlMs/ttlEstimated when omitted on input literal).
    const single = summarizeCacheForensics("codex", [
      {
        tool: "codex",
        session: "c1",
        project: "~/app",
        prevCtx: 40_000,
        currCtx: 42_000,
        lostTokens: 40_000,
        extraUsd: 0.09,
        gapMs: 6 * MIN,
        cause: "idle_ttl",
        ts: NOW.getTime(),
      },
    ]);
    expect(single.medianGapMs).toBe(6 * MIN);
    expect(single.p90GapMs).toBe(6 * MIN);
    expect(single.ttlEstimated).toBe(true);
    expect(single.idleTtl5m).toEqual({ count: 1, costUsd: 0.09, tokens: 40_000 });
    expect(single.idleTtl1h).toEqual({ count: 0, costUsd: 0, tokens: 0 });
    expect(single.worstBreak?.ttlMs).toBe(IDLE_TTL_MS);
    expect(single.worstBreak?.ttlEstimated).toBe(true);
  });

  it("tracks 1h Claude TTL across pure cacheRead turns without misclassifying <1h pauses as idle_ttl", () => {
    // Session A: 1h write on turn 1 -> pure cacheRead on turn 2 -> 20m pause + shapeHash diff on turn 3 -> shape_change (NOT idle_ttl!).
    // Session B: 1h write on turn 1 -> pure cacheRead on turn 2 -> 20m pause + same shapeHash on turn 3 -> active_miss (NOT idle_ttl!).
    // Session C: 1h write on turn 1 -> pure cacheRead on turn 2 -> 65m pause on turn 3 -> idle_ttl in idleTtl1h!
    const events: UsageEvent[] = [
      makeEvent("claude", 50 * MIN, { input: 2_000, cacheWrite1h: 80_000 }, { session: "1h-shape", shapeHash: "h1" }),
      makeEvent("claude", 45 * MIN, { input: 1_000, cacheRead: 82_000 }, { session: "1h-shape", shapeHash: "h1" }),
      makeEvent("claude", 25 * MIN, { input: 2_000, cacheWrite1h: 85_000, cacheRead: 0 }, { session: "1h-shape", shapeHash: "h2" }),

      makeEvent("claude", 50 * MIN, { input: 2_000, cacheWrite1h: 80_000 }, { session: "1h-active", shapeHash: "h1" }),
      makeEvent("claude", 45 * MIN, { input: 1_000, cacheRead: 82_000 }, { session: "1h-active", shapeHash: "h1" }),
      makeEvent("claude", 25 * MIN, { input: 2_000, cacheWrite1h: 85_000, cacheRead: 0 }, { session: "1h-active", shapeHash: "h1" }),

      makeEvent("claude", 90 * MIN, { input: 2_000, cacheWrite1h: 90_000 }, { session: "1h-expired", shapeHash: "h1" }),
      makeEvent("claude", 85 * MIN, { input: 1_000, cacheRead: 92_000 }, { session: "1h-expired", shapeHash: "h1" }),
      makeEvent("claude", 20 * MIN, { input: 2_000, cacheWrite1h: 95_000, cacheRead: 0 }, { session: "1h-expired", shapeHash: "h2" }),
    ];

    const [cf] = analyzeCacheForensics(events);
    expect(cf).toBeDefined();
    expect(cf!.breaks).toBe(3);
    expect(cf!.shapeChange.count).toBe(1);
    expect(cf!.activeMiss.count).toBe(1);
    expect(cf!.idleTtl.count).toBe(1);
    expect(cf!.idleTtl1h.count).toBe(1);
    expect(cf!.idleTtl5m.count).toBe(0);
    expect(cf!.ttlEstimated).toBe(false);
    expect(cf!.worstBreak?.cause).toBe("idle_ttl");
    expect(cf!.worstBreak?.ttlMs).toBe(IDLE_TTL_1H_MS);
    expect(cf!.worstBreak?.ttlEstimated).toBe(false);
    expect(formatIdleTtlLabel(cf!)).toBe("idle ≥1h");
  });

  it("resets active Claude TTL back to 5m after switching to 5m writes or compacting without a 1h write", () => {
    // Session 1: starts 1h, switches back to 5m write on turn 2, warms on turn 3, then 10m pause on turn 4 -> 5m idle_ttl!
    const switchEvents: UsageEvent[] = [
      makeEvent("claude", 50 * MIN, { input: 2_000, cacheWrite1h: 80_000 }, { session: "switch-5m" }),
      makeEvent("claude", 48 * MIN, { input: 1_000, cacheRead: 80_000, cacheWrite5m: 5_000 }, { session: "switch-5m" }),
      makeEvent("claude", 46 * MIN, { input: 1_000, cacheRead: 86_000 }, { session: "switch-5m" }),
      makeEvent("claude", 36 * MIN, { input: 2_000, cacheWrite5m: 88_000, cacheRead: 0 }, { session: "switch-5m" }),
    ];
    expect(inferSessionTtlMs(switchEvents[0]!, IDLE_TTL_MS)).toBe(IDLE_TTL_1H_MS);
    expect(inferSessionTtlMs(switchEvents[1]!, IDLE_TTL_1H_MS)).toBe(IDLE_TTL_MS);
    expect(inferSessionTtlMs(switchEvents[2]!, IDLE_TTL_MS)).toBe(IDLE_TTL_MS);

    const [switchSummary] = analyzeCacheForensics(switchEvents);
    expect(switchSummary!.breaks).toBe(1);
    expect(switchSummary!.idleTtl.count).toBe(1);
    expect(switchSummary!.idleTtl5m.count).toBe(1);
    expect(switchSummary!.idleTtl1h.count).toBe(0);
    expect(switchSummary!.worstBreak?.ttlMs).toBe(IDLE_TTL_MS);
    expect(formatIdleTtlLabel(switchSummary!)).toBe("idle ≥5m");

    // Session 2: starts 1h (100k), warms (100k), compacts to 30k (<60% of 100k) without cacheWrite1h, warms at 31k, then 10m pause -> 5m idle_ttl!
    // Session 3: also has a 65m 1h idle break -> combined summary formats as "idle ≥5m/1h".
    const mixedEvents: UsageEvent[] = [
      makeEvent("claude", 60 * MIN, { input: 2_000, cacheWrite1h: 98_000 }, { session: "compact-reset" }),
      makeEvent("claude", 58 * MIN, { input: 1_000, cacheRead: 100_000 }, { session: "compact-reset" }),
      makeEvent("claude", 55 * MIN, { input: 30_000, cacheRead: 0 }, { session: "compact-reset" }),
      makeEvent("claude", 53 * MIN, { input: 1_000, cacheRead: 30_000 }, { session: "compact-reset" }),
      makeEvent("claude", 43 * MIN, { input: 32_000, cacheRead: 0 }, { session: "compact-reset" }),

      makeEvent("claude", 90 * MIN, { input: 2_000, cacheWrite1h: 70_000 }, { session: "still-1h" }),
      makeEvent("claude", 85 * MIN, { input: 1_000, cacheRead: 72_000 }, { session: "still-1h" }),
      makeEvent("claude", 20 * MIN, { input: 2_000, cacheWrite1h: 75_000, cacheRead: 0 }, { session: "still-1h" }),
    ];
    const [mixedSummary] = analyzeCacheForensics(mixedEvents);
    expect(mixedSummary!.breaks).toBe(2);
    expect(mixedSummary!.idleTtl.count).toBe(2);
    expect(mixedSummary!.idleTtl5m.count).toBe(1);
    expect(mixedSummary!.idleTtl1h.count).toBe(1);
    expect(formatIdleTtlLabel(mixedSummary!)).toBe("idle ≥5m/1h");

    // Session 4: compacts to 30k WITH cacheWrite1h -> keeps 1h TTL across subsequent pure cacheRead turn!
    const compactKeep1h: UsageEvent[] = [
      makeEvent("claude", 60 * MIN, { input: 2_000, cacheWrite1h: 98_000 }, { session: "compact-keep-1h" }),
      makeEvent("claude", 58 * MIN, { input: 1_000, cacheRead: 100_000 }, { session: "compact-keep-1h" }),
      makeEvent("claude", 55 * MIN, { input: 1_000, cacheWrite1h: 29_000 }, { session: "compact-keep-1h" }),
      makeEvent("claude", 53 * MIN, { input: 1_000, cacheRead: 30_000 }, { session: "compact-keep-1h" }),
      makeEvent("claude", 33 * MIN, { input: 1_000, cacheWrite1h: 32_000, cacheRead: 0 }, { session: "compact-keep-1h" }),
    ];
    const [keep1hSummary] = analyzeCacheForensics(compactKeep1h);
    expect(keep1hSummary!.breaks).toBe(1);
    expect(keep1hSummary!.idleTtl.count).toBe(0);
    expect(keep1hSummary!.activeMiss.count).toBe(1);
  });

  it("marks Codex and Antigravity breaks as ttlEstimated and formats label as 'idle ≥5m (est.)'", () => {
    expect(isEstimatedTtlTool("claude")).toBe(false);
    expect(isEstimatedTtlTool("codex")).toBe(true);
    expect(isEstimatedTtlTool("antigravity")).toBe(true);

    const codexWarm = makeEvent("codex", 20 * MIN, { input: 5_000, cacheRead: 55_000 }, { session: "cx-1" });
    expect(inferSessionTtlMs(codexWarm, IDLE_TTL_1H_MS)).toBe(IDLE_TTL_MS);
    const codexCold = makeEvent("codex", 10 * MIN, { input: 62_000, cacheRead: 0 }, { session: "cx-1" });
    const agWarm = makeEvent("antigravity", 20 * MIN, { input: 5_000, cacheRead: 55_000 }, { session: "ag-1" });
    const agCold = makeEvent("antigravity", 12 * MIN, { input: 62_000, cacheRead: 0 }, { session: "ag-1" });

    const codexBreak = detectWarmCacheBreak(codexWarm, codexCold, "~/cx");
    const agBreak = detectWarmCacheBreak(agWarm, agCold, "~/ag");
    expect(codexBreak?.ttlMs).toBe(IDLE_TTL_MS);
    expect(codexBreak?.ttlEstimated).toBe(true);
    expect(agBreak?.ttlMs).toBe(IDLE_TTL_MS);
    expect(agBreak?.ttlEstimated).toBe(true);

    const summaries = analyzeCacheForensics([codexWarm, codexCold, agWarm, agCold]);
    for (const tool of ["codex", "antigravity"] as const) {
      const cf = summaries.find((s) => s.tool === tool)!;
      expect(cf.ttlEstimated).toBe(true);
      expect(cf.idleTtl.count).toBe(1);
      expect(cf.idleTtl5m.count).toBe(1);
      expect(cf.idleTtl1h.count).toBe(0);
      expect(cf.worstBreak?.ttlMs).toBe(IDLE_TTL_MS);
      expect(cf.worstBreak?.ttlEstimated).toBe(true);
      expect(formatIdleTtlLabel(cf)).toBe("idle ≥5m (est.)");
    }
  });

  it("formats gap durations cleanly across seconds, minutes, and hours", () => {
    expect(formatGap(0)).toBe("0s");
    expect(formatGap(30 * SEC)).toBe("30s");
    expect(formatGap(59_500)).toBe("1m");
    expect(formatGap(5 * MIN)).toBe("5m");
    expect(formatGap(5.5 * MIN)).toBe("5.5m");
    expect(formatGap(15 * MIN)).toBe("15m");
    expect(formatGap(1.5 * HOUR)).toBe("1.5h");
  });
});

describe("end-to-end Claude Code & Antigravity forensics wiring", () => {
  const roots: string[] = [];
  let root = "";

  const sources = (): LogSources => ({
    claude: [join(root, "claude", "projects")],
    codex: [join(root, "codex", "sessions")],
    antigravity: [join(root, "antigravity", "brain")],
    claudeConfig: [],
  });

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "inferencache-f11-"));
    roots.push(root);
    await mkdir(join(root, "claude", "projects", "-repo"), { recursive: true });
    await mkdir(join(root, "codex", "sessions"), { recursive: true });
    await mkdir(join(root, "antigravity", "brain", "ag-1", ".system_generated", "logs"), { recursive: true });
  });

  afterAll(async () => {
    for (const r of roots) await rm(r, { recursive: true, force: true });
  });

  it("classifies Claude shape_change vs idle_ttl from real JSONL shape lines and surfaces forensics in findings and CLI", async () => {
    const replyLine = (id: string, msBefore: number, usage: { in?: number; read?: number; w5m?: number }) =>
      JSON.stringify({
        type: "assistant",
        timestamp: atIso(msBefore),
        sessionId: "cc-1",
        cwd: "/Users/dev/my-repo",
        requestId: `req_${id}`,
        message: {
          id,
          model: "claude-opus-5-5",
          role: "assistant",
          content: [{ type: "text", text: "ok" }],
          usage: {
            input_tokens: usage.in ?? 0,
            output_tokens: 1_000,
            cache_read_input_tokens: usage.read ?? 0,
            cache_creation_input_tokens: usage.w5m ?? 0,
            cache_creation: { ephemeral_5m_input_tokens: usage.w5m ?? 0, ephemeral_1h_input_tokens: 0 },
          },
        },
      });

    const claudeLines = [
      // Turn 1: warm baseline with shape s1
      JSON.stringify({ type: "api-request-shape", sessionId: "cc-1", shapeHash: "s1", timestamp: atIso(40 * MIN), shape: { system: 1000, tools: ["Read"] } }),
      replyLine("m1", 40 * MIN, { in: 1_000, read: 80_000 }),
      // Turn 2: 2m later, shapeHash changes to s2 -> shape_change!
      JSON.stringify({ type: "api-request", sessionId: "cc-1", shapeHash: "s2", timestamp: atIso(38 * MIN) }),
      replyLine("m2", 38 * MIN, { in: 1_000, w5m: 85_000, read: 0 }),
      // Turn 3: warm again with s2
      replyLine("m3", 36 * MIN, { in: 1_000, read: 90_000 }),
      // Turn 4: 10m later, idle_ttl!
      JSON.stringify({ type: "api-request", sessionId: "cc-1", shapeHash: "s2", timestamp: atIso(26 * MIN) }),
      replyLine("m4", 26 * MIN, { in: 1_000, w5m: 95_000, read: 0 }),
      // Turn 5: warm again
      replyLine("m5", 24 * MIN, { in: 1_000, read: 100_000 }),
      // Turn 6: 6m later, idle_ttl!
      replyLine("m6", 18 * MIN, { in: 1_000, w5m: 105_000, read: 0 }),
    ].join("\n") + "\n";

    await writeFile(join(root, "claude", "projects", "-repo", "cc-1.jsonl"), claudeLines);

    // Antigravity: 1 warm->cold idle_ttl, 1 warm->cold active_miss, and 2 cold->cold consecutive retries.
    const agTurn = (step: number, msBefore: number, input: number, cacheRead: number) =>
      JSON.stringify({
        step_index: step,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: atIso(msBefore),
        model: "gemini-4-neon-high",
        input_tokens: input,
        cache_read_tokens: cacheRead,
        output_tokens: 500,
      });

    const agLines = [
      agTurn(1, 50 * MIN, 1_000, 60_000), // warm
      agTurn(2, 43 * MIN, 62_000, 0), // warm->cold idle_ttl (7m)
      agTurn(3, 42 * MIN, 63_000, 0), // cold->cold retry (1m) — excluded!
      agTurn(4, 41 * MIN, 64_000, 0), // cold->cold retry (1m) — excluded!
      agTurn(5, 40 * MIN, 2_000, 65_000), // re-warmed
      agTurn(6, 38 * MIN, 68_000, 0), // warm->cold active_miss (2m)
    ].join("\n") + "\n";

    await writeFile(join(root, "antigravity", "brain", "ag-1", ".system_generated", "logs", "transcript.jsonl"), agLines);

    const log: UsageLog = await new UsageReader(sources()).read(NOW.getTime());
    const data = summarizeUsage(log, { now: NOW, range: "24h", home: "/Users/dev" });

    const ccForensics = data.insights.cacheForensics.find((c) => c.tool === "claude")!;
    expect(ccForensics.breaks).toBe(3);
    expect(ccForensics.idleTtl.count).toBe(2);
    expect(ccForensics.shapeChange.count).toBe(1);
    expect(ccForensics.activeMiss.count).toBe(0);
    // Gaps: [2m, 6m, 10m] -> median 6m, p90 10m
    expect(ccForensics.medianGapMs).toBe(6 * MIN);
    expect(ccForensics.p90GapMs).toBe(10 * MIN);

    const ccFinding = data.insights.findings.find((f) => f.id === "claude-cache-breaks")!;
    expect(ccFinding.title).toContain("2 of 3 Claude Code cache breaks were ≥5m idle pauses");
    expect(ccFinding.evidence.some((e) => e.label === "Idle pauses (≥5m)")).toBe(true);
    expect(ccFinding.evidence.some((e) => e.label === "Prefix/tool changes (<5m)")).toBe(true);
    expect(ccFinding.evidence.some((e) => e.label === "Gap before break" && e.value.includes("median 6m · p90 10m"))).toBe(true);

    const agForensics = data.insights.cacheForensics.find((c) => c.tool === "antigravity")!;
    expect(agForensics.breaks).toBe(2);
    expect(agForensics.idleTtl.count).toBe(1);
    expect(agForensics.activeMiss.count).toBe(1);
    expect(agForensics.shapeChange.count).toBe(0);

    const cliText = formatUsage(data);
    expect(cliText).toContain("2 idle ≥5m");
    expect(cliText).toContain("1 shape change");
    expect(cliText).toContain("gap median 6m, p90 10m");
    expect(cliText).toContain("1 active miss");
  });
});

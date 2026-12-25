import { basename } from "node:path";
import {
  CACHE_BREAK_MIN_CTX,
  contextTokens as contextOf,
  detectWarmCacheBreak,
  formatGap,
  IDLE_TTL_1H_MS,
  IDLE_TTL_MS,
  inferSessionTtlMs,
  summarizeCacheForensics,
  type CacheBreakCause,
  type CacheBreakEvent,
  type CacheForensicsSummary,
} from "./diagnostics/cache-forensics.ts";
import { analyzePayloadBloat, payloadBloatFinding, type PayloadBloatSummary, type PayloadRecords } from "./diagnostics/payload-bloat.ts";
import {
  analyzeSchemaTax,
  schemaTaxFinding,
  type AntigravitySchemaTax,
  type ClaudeSchemaTax,
  type ClaudeSessionShapeRecord,
  type McpServerSchemaStat,
  type SchemaTaxSummary,
} from "./diagnostics/schema-tax.ts";
import {
  analyzeWorkflowMetrics,
  waitTimeFindings,
  type BranchSummary,
  type HotFileSummary,
  type WaitTimeByModel,
  type WaitTimeByTool,
  type WaitTimeSession,
  type WaitTimeSummary,
} from "./diagnostics/workflow-metrics.ts";
import {
  analyzeErrorClusters,
  analyzeSubagentRouting,
  errorClusterFindings,
  subagentRoutingFinding,
  type ErrorClustersReport,
  type SubagentRoutingReport,
} from "./diagnostics/friction-routing.ts";
import { costByKind, costUsd } from "./pricing.ts";
import { addSpend, noSpend, type SessionSpend } from "./session-spend.ts";
import type { Tool, ToolReport, UsageEvent } from "./usage.ts";

export type {
  CacheBreakCategory,
  CacheBreakCause,
  CacheForensicsSummary,
  WorstCacheBreak,
} from "./diagnostics/cache-forensics.ts";
export type { PayloadBloatSummary, PayloadRecords } from "./diagnostics/payload-bloat.ts";
export type { AntigravitySchemaTax, ClaudeSchemaTax, ClaudeSessionShapeRecord, McpServerSchemaStat, SchemaTaxSummary };
export type { BranchSummary, HotFileSummary, WaitTimeByModel, WaitTimeByTool, WaitTimeSession, WaitTimeSummary };
export type {
  AntigravityLaunchRouting,
  ClaudeSubagentRouting,
  ErrorAgentSummary,
  ErrorAttribution,
  ErrorCategory,
  ErrorCluster,
  ErrorClustersReport,
  ModelTier,
  RetryStreak,
  SubagentLaunch,
  SubagentLaunchModelCount,
  SubagentLaunchTypeSummary,
  SubagentModelDistribution,
  SubagentRoutingReport,
  ToolModelTierSummary,
} from "./diagnostics/friction-routing.ts";

// Findings: what the local agent logs say, worded as things to know or do, each with the evidence behind it. Worked
// out from the events in the range shown (plan value uses the last 30 days, like the plan's own bill).

const HOUR = 3_600_000;
const FIVE_HOURS = 5 * HOUR;
/** A longer gap between two replies counts as time away. Kept above most tool runs, so a slow build still counts as use. */
const ACTIVE_GAP_MS = 15 * 60_000;
// Claude Code starts every reply with a large system prompt and tool list, so its bar is higher.
const LONG_CONTEXT: Record<Tool, number> = { claude: 300_000, codex: 100_000, antigravity: 150_000 };
const NAMES: Record<Tool, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" };
const NOUNS: Record<Tool, string> = { claude: "replies", codex: "responses", antigravity: "turns" };

/** value: the plan pays off. waste: money or limits going unused or running out. lever: a change that stretches the plan. info: worth knowing. */
export type FindingKind = "value" | "waste" | "lever" | "info";

export interface Finding {
  id: string;
  tool: Tool;
  kind: FindingKind;
  title: string;
  /** The number to show large, already formatted. */
  figure: string;
  /** What the figure is, in a few words. */
  figureNote: string;
  summary: string;
  evidence: { label: string; value: string }[];
  action: string | null;
  /** Something to type, when the action is one. */
  command: string | null;
}

export interface SessionSummary {
  tool: Tool;
  session: string;
  project: string;
  start: number;
  end: number;
  /** Time in use: the gaps between replies, without pauses longer than ACTIVE_GAP_MS. A resumed session's end - start counts the days away too. */
  activeMs: number;
  events: number;
  valueUsd: number;
  /** Every token the session's turns read or wrote. */
  tokens: number;
  /** What valueUsd and tokens are made of. */
  spend: SessionSpend;
  /** The model that did most of the session's value. */
  model: string | null;
  /** Tokens read or written per reply on average: how much context each reply carried. */
  avgContext: number;
  /** Context size on the session's first turn. */
  startContext: number;
  /** Largest context size reached during the session. */
  peakContext: number;
  /** Share of prompt tokens served from the provider's prompt cache (0..1). */
  cacheHitRate: number;
  /** Turns where a warm context lost over half its cached prefix without compacting. */
  cacheBreaks: number;
  /** Downsampled context curve (up to 16 points) across turns in the session. */
  growthCurve: number[];
  /** True when this session ran as a subagent. */
  isSubagent: boolean;
  /** What the session was about. Private text: set only for the dashboard page (UsageOptions.forPage), null when nothing says. */
  title?: string | null;
}

export interface ToolCallBloat {
  tool: Tool;
  name: string;
  calls: number;
  addedTokens: number;
  avgAddedTokens: number;
}

export interface CacheHealthSummary {
  tool: Tool;
  hitRate: number;
  cachedTokens: number;
  totalReadTokens: number;
  breaks: number;
  breakCostUsd: number;
  /** The part of breakCostUsd on turns that also recovered from a tool error, which error recovery counts too. */
  breakCostInRecoveryUsd: number;
  /** Tokens sent again at full price because the cache had gone cold. */
  breakTokens: number;
  /** The part of breakTokens on turns that error recovery counts too. */
  breakTokensInRecovery: number;
}

export interface SubagentSummary {
  tool: Tool;
  sessions: number;
  events: number;
  tokens: number;
  valueUsd: number;
  shareOfValue: number;
}

export interface Insights {
  findings: Finding[];
  /** Value by weekday (Monday first) and hour, in this machine's time zone. */
  rhythm: number[][];
  /** Tokens by weekday (Monday first) and hour, the same grid as rhythm. */
  rhythmTokens: number[][];
  /** Claude Code's 5-hour windows in the range, oldest first. */
  windows: { start: number; valueUsd: number; tokens: number }[];
  /** The costliest sessions in the range. With InsightsOptions.sessionsPerAgent, enough to list any one agent's. */
  sessions: SessionSummary[];
  /** Prompt-cache hit rate and cache-break cost per coding agent. */
  cacheHealth: CacheHealthSummary[];
  /** Idle-cliff vs. active cache-break forensics per coding agent. */
  cacheForensics: CacheForensicsSummary[];
  /** Tool calls ranked by context tokens added on the following turn. */
  toolBloat: ToolCallBloat[];
  /** Subagent usage and share of total value per coding agent. */
  subagents: SubagentSummary[];
  /** Jumbo tool payloads, file/media re-reads, and bounded downstream amplification. */
  payloadBloat: PayloadBloatSummary;
  /** Unused tool & MCP schema tax plus attachment and Turn-1 baseline stats. */
  schemaTax: SchemaTaxSummary;
  /** Model thinking, tool streaming, bounded turn latency, and tool execution wait time (F-14). */
  waitTime: WaitTimeSummary;
  /** Spend, tokens, and thinking time grouped by git branch (F-15). */
  byBranch: BranchSummary[];
  /** Top workspace files touched across Claude Code and Antigravity (F-15). */
  hotFiles: HotFileSummary[];
  /** Recurring tool errors, recovery cost, and consecutive retry streaks across agents. */
  errorClusters: ErrorClustersReport;
  /** Antigravity subagent model choices and Claude Code subagent model distribution. */
  subagentRouting: SubagentRoutingReport;
}

// ---- formatting ------------------------------------------------------------------------------------------------------

const nf = new Intl.NumberFormat("en-US");
export function money(n: number): string {
  if (n === 0) return "$0";
  if (Math.abs(n) < 0.01) return `$${n.toFixed(4)}`;
  if (Math.abs(n) < 100) return `$${n.toFixed(2)}`;
  return `$${nf.format(Math.round(n))}`;
}
const share = (part: number, whole: number): string => (whole > 0 ? `${Math.round((100 * part) / whole)}%` : "0%");
const thousands = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));
const day = (ts: number): string => new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" });
function clock(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  return h === 0 ? "midnight" : h === 12 ? "noon" : `${h % 12} ${h < 12 ? "AM" : "PM"}`;
}

/** "claude-opus-5-5" → "Opus 5.5"; "gemini-4-neon-high" → "Gemini 4 Neon"; other ids as they are. */
export function modelName(model: string | null): string {
  if (!model) return "Unknown model";
  const c = /claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(model);
  if (c) return `${c[1]!.charAt(0).toUpperCase()}${c[1]!.slice(1)} ${c[2]}${c[3] ? `.${c[3]}` : ""}`;
  const g = /^gemini-(\d+(?:\.\d+)?)-(carbon|neon|hydrogen|pro|flash-lite|flash)(?:-|$)/i.exec(model);
  if (g) {
    const tier = g[2]!.toLowerCase() === "flash-lite" ? "Flash-Lite" : g[2]!.charAt(0).toUpperCase() + g[2]!.slice(1).toLowerCase();
    return `Gemini ${g[1]} ${tier}`;
  }
  return model;
}

const sum = (events: readonly UsageEvent[]): number => events.reduce((a, e) => a + (e.valueUsd ?? 0), 0);
const totalTokensOf = (e: UsageEvent): number => contextOf(e) + e.usage.output;

// ---- 5-hour windows --------------------------------------------------------------------------------------------------

/** Claude Code's 5-hour windows: each opens at the start of the hour of the first reply after the last one closed. */
export function fiveHourBlocks(events: readonly UsageEvent[]): { start: number; first: number; valueUsd: number; tokens: number }[] {
  const blocks: { start: number; first: number; valueUsd: number; tokens: number }[] = [];
  for (const e of events) {
    const last = blocks[blocks.length - 1];
    if (!last || e.ts >= last.start + FIVE_HOURS) {
      const start = new Date(e.ts);
      start.setMinutes(0, 0, 0);
      blocks.push({ start: start.getTime(), first: e.ts, valueUsd: e.valueUsd ?? 0, tokens: totalTokensOf(e) });
    } else {
      last.valueUsd += e.valueUsd ?? 0;
      last.tokens += totalTokensOf(e);
    }
  }
  return blocks;
}

// ---- context efficiency analysis (cache breaks, tool bloat, growth curves, subagents) --------------------------------

/** Downsamples a series of context sizes to at most `maxPoints` points, preserving start, end, and peaks. */
function downsampleCurve(values: readonly number[], maxPoints = 16): number[] {
  if (values.length <= maxPoints) return [...values];
  const out: number[] = [];
  const step = (values.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    const idx = Math.min(values.length - 1, Math.round(i * step));
    out.push(values[idx]!);
  }
  return out;
}

interface SessionAnalysis {
  sessions: SessionSummary[];
  cacheHealth: CacheHealthSummary[];
  cacheForensics: CacheForensicsSummary[];
  toolBloat: ToolCallBloat[];
  subagents: SubagentSummary[];
}

/** How many sessions a list shows. */
export const SESSIONS_SHOWN = 8;

/** The sessions a list needs to be right for any one agent, whether it ranks by dollars or by tokens. */
function topSessionsPerAgent(byValue: readonly SessionSummary[]): SessionSummary[] {
  const keep = new Set<SessionSummary>();
  for (const tool of new Set(byValue.map((s) => s.tool))) {
    const own = byValue.filter((s) => s.tool === tool);
    for (const s of own.slice(0, SESSIONS_SHOWN)) keep.add(s);
    for (const s of own.sort((a, b) => b.tokens - a.tokens).slice(0, SESSIONS_SHOWN)) keep.add(s);
  }
  return byValue.filter((s) => keep.has(s));
}

function analyzeSessions(events: readonly UsageEvent[], short: (path: string) => string, options: InsightsOptions): SessionAnalysis {
  const { onBreak } = options;
  const bySession = new Map<string, UsageEvent[]>();
  for (const e of events) {
    const key = `${e.tool}\0${e.session}`;
    const list = bySession.get(key);
    if (list) list.push(e);
    else bySession.set(key, [e]);
  }

  const healthMap = new Map<Tool, CacheHealthSummary>();
  const ensureHealth = (tool: Tool): CacheHealthSummary => {
    let h = healthMap.get(tool);
    if (!h) {
      h = { tool, hitRate: 0, cachedTokens: 0, totalReadTokens: 0, breaks: 0, breakCostUsd: 0, breakCostInRecoveryUsd: 0, breakTokens: 0, breakTokensInRecovery: 0 };
      healthMap.set(tool, h);
    }
    return h;
  };

  const bloatMap = new Map<string, { tool: Tool; name: string; calls: number; addedTokens: number }>();
  const breaksByTool = new Map<Tool, CacheBreakEvent[]>();
  const sessionSummaries: SessionSummary[] = [];

  for (const list of bySession.values()) {
    list.sort((a, b) => a.ts - b.ts);
    const first = list[0]!;
    const tool = first.tool;
    const project = first.project === null ? "(unknown folder)" : short(first.project);
    const health = ensureHealth(tool);

    let valueUsd = 0;
    let tokens = 0;
    const spend: SessionSpend = { usd: null, tokens: noSpend(), unpricedTokens: 0 };
    let totalCtx = 0;
    let totalCached = 0;
    let peakCtx = 0;
    let sessionBreaks = 0;
    let activeMs = 0;
    const models = new Map<string, number>();
    const curve: number[] = [];
    let isSubagent = false;
    let activeTtlMs = inferSessionTtlMs(first, IDLE_TTL_MS);

    for (let i = 0; i < list.length; i++) {
      const curr = list[i]!;
      const ctx = contextOf(curr);
      curve.push(ctx);
      if (curr.isSubagent) isSubagent = true;
      valueUsd += curr.valueUsd ?? 0;
      tokens += totalTokensOf(curr);
      const { cacheRead, cacheWrite5m, cacheWrite1h, input, output } = curr.usage;
      addSpend(spend.tokens, { cacheRead, cacheWrite: cacheWrite5m + cacheWrite1h, input, output });
      const split = curr.valueUsd === null ? null : costByKind(curr.model, curr.usage, new Date(curr.ts));
      if (split) addSpend((spend.usd ??= noSpend()), split);
      else spend.unpricedTokens += totalTokensOf(curr);
      totalCtx += ctx;
      totalCached += curr.usage.cacheRead;
      if (ctx > peakCtx) peakCtx = ctx;
      models.set(curr.model ?? "", (models.get(curr.model ?? "") ?? 0) + (curr.valueUsd ?? 0));

      health.cachedTokens += curr.usage.cacheRead;
      health.totalReadTokens += ctx;

      if (i > 0) {
        const prev = list[i - 1]!;
        const prevCtx = contextOf(prev);
        const gapMs = curr.ts - prev.ts;
        if (gapMs <= ACTIVE_GAP_MS) activeMs += gapMs;

        // Warm->cold cache break: warm context (>=20k) that didn't compact/clear, yet lost >50% of its cached prefix.
        const brk = detectWarmCacheBreak(prev, curr, project, activeTtlMs);
        const priorTtlMs = ctx < prevCtx * 0.6 ? IDLE_TTL_MS : activeTtlMs;
        activeTtlMs = inferSessionTtlMs(curr, priorTtlMs);
        if (brk) {
          onBreak?.(curr, brk.extraUsd, brk.lostTokens);
          sessionBreaks++;
          health.breaks++;
          health.breakCostUsd += brk.extraUsd;
          health.breakTokens += brk.lostTokens;
          if (curr.errorTools && curr.errorTools.length > 0) {
            health.breakCostInRecoveryUsd += brk.extraUsd;
            health.breakTokensInRecovery += brk.lostTokens;
          }
          const toolBreaks = breaksByTool.get(tool);
          if (toolBreaks) toolBreaks.push(brk);
          else breaksByTool.set(tool, [brk]);
        }

        // Tool-call context bloat: positive context growth from prev turn's tool calls to curr turn.
        const delta = ctx - prevCtx;
        if (delta > 0 && prev.tools && prev.tools.length > 0) {
          const perCall = delta / prev.tools.length;
          for (const name of prev.tools) {
            const bk = `${tool}\0${name}`;
            const b = bloatMap.get(bk) ?? { tool, name, calls: 0, addedTokens: 0 };
            b.calls++;
            b.addedTokens += perCall;
            bloatMap.set(bk, b);
          }
        }
      }
    }

    sessionSummaries.push({
      tool,
      session: first.session,
      project,
      start: first.ts,
      end: list[list.length - 1]!.ts,
      activeMs,
      events: list.length,
      valueUsd,
      tokens,
      spend,
      model: [...models].sort((a, b) => b[1] - a[1])[0]?.[0] || null,
      avgContext: totalCtx / list.length,
      startContext: curve[0] ?? 0,
      peakContext: peakCtx,
      cacheHitRate: totalCtx > 0 ? totalCached / totalCtx : 0,
      cacheBreaks: sessionBreaks,
      growthCurve: downsampleCurve(curve, 16),
      isSubagent,
    });
  }

  const cacheHealth = [...healthMap.values()].map((h) => ({
    ...h,
    hitRate: h.totalReadTokens > 0 ? h.cachedTokens / h.totalReadTokens : 0,
  }));
  const cacheForensics = [...healthMap.keys()].map((tool) => summarizeCacheForensics(tool, breaksByTool.get(tool) ?? []));

  const toolBloat: ToolCallBloat[] = [...bloatMap.values()]
    .map((b) => ({ ...b, addedTokens: Math.round(b.addedTokens), avgAddedTokens: Math.round(b.addedTokens / b.calls) }))
    .sort((a, b) => b.addedTokens - a.addedTokens)
    .slice(0, 12);

  // Subagent share per tool.
  const subMap = new Map<Tool, { sessions: Set<string>; events: number; tokens: number; valueUsd: number }>();
  const toolTotals = new Map<Tool, number>();
  for (const e of events) {
    toolTotals.set(e.tool, (toolTotals.get(e.tool) ?? 0) + (e.valueUsd ?? 0));
    if (!e.isSubagent) continue;
    const s = subMap.get(e.tool) ?? { sessions: new Set(), events: 0, tokens: 0, valueUsd: 0 };
    s.sessions.add(e.session);
    s.events++;
    s.tokens += totalTokensOf(e);
    s.valueUsd += e.valueUsd ?? 0;
    subMap.set(e.tool, s);
  }
  const subagents: SubagentSummary[] = [...subMap.entries()]
    .map(([tool, s]) => {
      const whole = toolTotals.get(tool) ?? 0;
      return {
        tool,
        sessions: s.sessions.size,
        events: s.events,
        tokens: s.tokens,
        valueUsd: s.valueUsd,
        shareOfValue: whole > 0 ? s.valueUsd / whole : 0,
      };
    })
    .sort((a, b) => b.valueUsd - a.valueUsd);

  sessionSummaries.sort((a, b) => b.valueUsd - a.valueUsd || b.peakContext - a.peakContext);

  return {
    sessions: options.sessionsPerAgent ? topSessionsPerAgent(sessionSummaries) : sessionSummaries.slice(0, SESSIONS_SHOWN),
    cacheHealth,
    cacheForensics,
    toolBloat,
    subagents,
  };
}

// ---- findings --------------------------------------------------------------------------------------------------------

function planFinding(t: ToolReport): Finding | null {
  const plan = t.plan;
  if (!plan || !plan.monthlyUsd || t.last30Usd <= 0) return null;
  const price = `${money(plan.monthlyUsd).replace(/\.00$/, "")}/month`;
  const span = t.since !== null ? `since ${day(t.since)}` : "in the last 30 days";
  const evidence = [
    { label: "Plan", value: `${plan.name}, ${price}${plan.source === "set" ? " (the price you set)" : " list price"}` },
    { label: "Work at API prices", value: `${money(t.last30Usd)} ${span}` },
  ];
  if (t.since !== null) evidence.push({ label: "Log", value: `Starts ${day(t.since)}, so this covers less than 30 days` });
  const multiple = t.last30Usd / plan.monthlyUsd;
  if (multiple >= 1) {
    return {
      id: `${t.tool}-plan`,
      tool: t.tool,
      kind: "value",
      title: `Your ${plan.name} plan did ${multiple >= 10 ? Math.round(multiple) : multiple.toFixed(1)}× its price in work`,
      figure: `${multiple >= 10 ? Math.round(multiple) : multiple.toFixed(1)}×`,
      figureNote: "what the plan costs",
      summary: `${t.name} did ${money(t.last30Usd)} of work at API list prices ${span}, on a plan that costs ${price}.`,
      evidence,
      action: `Keep the plan. Paying per token for the same work would have cost ${money(t.last30Usd - plan.monthlyUsd)} more.`,
      command: null,
    };
  }
  // Unpriced work is missing from the total, so it can't show that the plan cost more than it did.
  if (t.totals.unpricedEvents > 0) return null;
  return {
    id: `${t.tool}-plan`,
    tool: t.tool,
    kind: "waste",
    title: `${t.name} cost more than the work it did`,
    figure: money(plan.monthlyUsd - t.last30Usd),
    figureNote: "paid for and not used",
    summary: `${money(t.last30Usd)} of work at API list prices ${span}, on a plan that costs ${price}.`,
    evidence,
    action: `Put it to more use, or pay per token: the same work would have cost ${money(t.last30Usd)}.`,
    command: null,
  };
}

const PREMIUM_CLAUDE = /opus|fable|mythos/i;
const CHEAPER_CLAUDE = "claude-sonnet-5-5";

function modelMixFinding(events: readonly UsageEvent[]): Finding | null {
  const claude = events.filter((e) => e.tool === "claude");
  const total = sum(claude);
  const premium = claude.filter((e) => PREMIUM_CLAUDE.test(e.model ?? ""));
  const premiumUsd = sum(premium);
  if (premium.length < 10 || total <= 0 || premiumUsd / total < 0.3) return null;
  let asCheaper = 0;
  for (const e of premium) {
    const v = costUsd(CHEAPER_CLAUDE, e.usage, new Date(e.ts));
    if (v === null) return null;
    asCheaper += v;
  }
  if (asCheaper <= 0 || asCheaper >= premiumUsd) return null;
  const byModel = new Map<string, number>();
  for (const e of claude) byModel.set(modelName(e.model), (byModel.get(modelName(e.model)) ?? 0) + (e.valueUsd ?? 0));
  const ranked = [...byModel].sort((a, b) => b[1] - a[1]);
  const top = modelName(premium.reduce<UsageEvent | null>((best, e) => (best && (best.valueUsd ?? 0) >= (e.valueUsd ?? 0) ? best : e), null)?.model ?? null);
  const premiumNames = [...new Set(premium.map((e) => modelName(e.model)))];
  const who = premiumNames.length === 1 ? premiumNames[0]! : `${top} and other large models`;
  return {
    id: "claude-model-mix",
    tool: "claude",
    kind: "lever",
    title: `${who} did ${share(premiumUsd, total)} of your Claude Code work`,
    figure: `${(premiumUsd / asCheaper).toFixed(1)}×`,
    figureNote: "further on Sonnet 5.5",
    summary: `The same tokens on Sonnet 5.5 would be worth ${money(asCheaper)} instead of ${money(premiumUsd)}. Larger models use up a plan's limits faster, so routine work on Sonnet makes them last longer.`,
    evidence: ranked.slice(0, 4).map(([name, usd]) => ({ label: name, value: `${money(usd)} · ${share(usd, total)}` })),
    action: "Use Sonnet for routine edits, reviews and questions, and switch back for hard problems.",
    command: "/model sonnet",
  };
}

const PREMIUM_GEMINI = /gemini-(4-(carbon|neon)|3(\.\d+)?-pro|2\.5-pro)/i;
const CHEAPER_GEMINI = "gemini-4-hydrogen";

function antigravityModelMixFinding(events: readonly UsageEvent[]): Finding | null {
  const ag = events.filter((e) => e.tool === "antigravity");
  const total = sum(ag);
  const premium = ag.filter((e) => PREMIUM_GEMINI.test(e.model ?? ""));
  const premiumUsd = sum(premium);
  if (premium.length < 10 || total <= 0 || premiumUsd / total < 0.4) return null;
  let asCheaper = 0;
  for (const e of premium) {
    const v = costUsd(CHEAPER_GEMINI, e.usage, new Date(e.ts));
    if (v === null) return null;
    asCheaper += v;
  }
  if (asCheaper <= 0 || asCheaper >= premiumUsd) return null;
  const byModel = new Map<string, number>();
  for (const e of ag) byModel.set(modelName(e.model), (byModel.get(modelName(e.model)) ?? 0) + (e.valueUsd ?? 0));
  const ranked = [...byModel].sort((a, b) => b[1] - a[1]);
  const top = modelName(premium.reduce<UsageEvent | null>((best, e) => (best && (best.valueUsd ?? 0) >= (e.valueUsd ?? 0) ? best : e), null)?.model ?? null);
  const premiumNames = [...new Set(premium.map((e) => modelName(e.model)))];
  const who = premiumNames.length === 1 ? premiumNames[0]! : `${top} and other large models`;
  return {
    id: "antigravity-model-mix",
    tool: "antigravity",
    kind: "lever",
    title: `${who} did ${share(premiumUsd, total)} of your Antigravity work`,
    figure: `${(premiumUsd / asCheaper).toFixed(1)}×`,
    figureNote: "further on Hydrogen",
    summary: `The same tokens on Gemini 4 Hydrogen would be worth ${money(asCheaper)} instead of ${money(premiumUsd)}. Routing routine file lookups and smaller edits to a faster model stretches compute and quota.`,
    evidence: ranked.slice(0, 4).map(([name, usd]) => ({ label: name, value: `${money(usd)} · ${share(usd, total)}` })),
    action: "Use Hydrogen or Flash for routine exploration and subagents, and keep Carbon or Neon for hard architecture and debugging.",
    command: null,
  };
}

function contextFinding(tool: Tool, events: readonly UsageEvent[], short: (p: string) => string): Finding | null {
  const mine = events.filter((e) => e.tool === tool);
  const total = sum(mine);
  const limit = LONG_CONTEXT[tool];
  const heavy = mine.filter((e) => contextOf(e) > limit);
  const heavyUsd = sum(heavy);
  if (mine.length < 20 || total <= 0 || heavyUsd / total < 0.25) return null;
  const sessions = new Map<string, { n: number; ctx: number; project: string | null; first: number }>();
  for (const e of mine) {
    const s = sessions.get(e.session) ?? { n: 0, ctx: 0, project: e.project, first: e.ts };
    s.n++;
    s.ctx += contextOf(e);
    sessions.set(e.session, s);
  }
  const worst = [...sessions.values()].filter((s) => s.n >= 5).sort((a, b) => b.ctx / b.n - a.ctx / a.n)[0];
  const sizes = mine.map(contextOf).sort((a, b) => a - b);
  const evidence = [
    { label: `A typical ${NOUNS[tool].replace(/s$/, "")} carries`, value: `${thousands(sizes[sizes.length >> 1] ?? 0)} tokens` },
    { label: `Long-context ${NOUNS[tool]}`, value: `${nf.format(heavy.length)} of ${nf.format(mine.length)}` },
    { label: "Their value", value: `${money(heavyUsd)} of ${money(total)}` },
  ];
  if (worst) evidence.push({ label: "Heaviest session", value: `${thousands(worst.ctx / worst.n)} tokens a turn · ${worst.project ? basename(short(worst.project)) : "unknown folder"}, ${day(worst.first)}` });
  const fresh = tool === "claude" ? "/clear" : tool === "codex" ? "/new" : "/compact";
  return {
    id: `${tool}-context`,
    tool,
    kind: "lever",
    title: `${share(heavyUsd, total)} of ${NAMES[tool]}'s work went to ${NOUNS[tool]} carrying over ${thousands(limit)} tokens of context`,
    figure: share(heavyUsd, total),
    figureNote: `of the value, from ${share(heavy.length, mine.length)} of ${NOUNS[tool]}`,
    summary: "Every turn reads the whole conversation so far again, so a session that runs on across tasks gets more expensive with each step, and uses up limits faster.",
    evidence,
    action: tool === "antigravity"
      ? "Use /compact when a conversation runs long, or start a new conversation between unrelated tasks."
      : `Start fresh between unrelated tasks with ${fresh}, or use /compact when a session has run long.`,
    command: fresh,
  };
}

function cacheFinding(tool: Tool, events: readonly UsageEvent[]): Finding | null {
  const mine = events.filter((e) => e.tool === tool);
  let actual = 0;
  let without = 0;
  let read = 0;
  let all = 0;
  for (const e of mine) {
    const a = e.valueUsd;
    const w = costUsd(e.model, { ...e.usage, input: e.usage.input + e.usage.cacheRead, cacheRead: 0 }, new Date(e.ts));
    if (a === null || w === null) continue;
    actual += a;
    without += w;
    read += e.usage.cacheRead;
    all += contextOf(e);
  }
  const saved = without - actual;
  if (saved <= 0 || actual <= 0) return null;
  return {
    id: `${tool}-cache`,
    tool,
    kind: "value",
    title: `Prompt caching made ${NAMES[tool]}'s work ${share(saved, without)} cheaper`,
    figure: money(saved),
    figureNote: "less, from the provider's prompt cache",
    summary: `${share(read, all)} of what ${NAMES[tool]} read came from the provider's prompt cache, at a fraction of the normal price. Without it the same work would be worth ${money(without)}, not ${money(actual)}. It's a large part of why your limits last.`,
    evidence: [
      { label: "Read from the cache", value: `${thousands(read)} tokens` },
      { label: "Worth without the cache", value: money(without) },
    ],
    action: null,
    command: null,
  };
}

const CAUSE_LABEL: Record<CacheBreakCause, string> = {
  idle_ttl: "idle ≥5m",
  shape_change: "shape change",
  active_miss: "active miss",
};

function cacheBreakFinding(
  health: CacheHealthSummary,
  forensics: CacheForensicsSummary | undefined,
): Finding | null {
  if (health.breaks < 2 || (health.breakCostUsd < 0.05 && health.breaks < 3)) return null;
  const idleCount = forensics?.idleTtl.count ?? 0;
  const idle1hCount = forensics?.idleTtl1h?.count ?? 0;
  const idle5mCount = forensics?.idleTtl5m?.count ?? Math.max(0, idleCount - idle1hCount);
  const shapeCount = forensics?.shapeChange.count ?? 0;
  const activeCount = forensics?.activeMiss.count ?? 0;
  const isEstimatedTtl = forensics?.ttlEstimated ?? health.tool !== "claude";
  const only1h = !isEstimatedTtl && idle1hCount > 0 && idle5mCount === 0;
  const mixed1h = !isEstimatedTtl && idle1hCount > 0 && idle5mCount > 0;
  const idleDominates = forensics !== undefined && idleCount > 0 && idleCount / health.breaks >= 0.6;
  const shapeDominates = !idleDominates && forensics !== undefined && shapeCount > 0 && shapeCount / health.breaks >= 0.5;

  const idlePhrase = isEstimatedTtl
    ? "idle pauses (≥5m est.)"
    : mixed1h
      ? "idle TTL expirations (5m/1h)"
      : only1h
        ? "≥1h idle pauses"
        : "≥5m idle pauses";
  const idleShortTag = isEstimatedTtl
    ? "idle ≥5m est."
    : mixed1h
      ? "idle 5m/1h"
      : only1h
        ? "idle ≥1h"
        : "idle ≥5m";
  const withinWindowLabel = isEstimatedTtl
    ? "<5m est."
    : mixed1h
      ? "within TTL"
      : only1h
        ? "<1h"
        : "<5m";
  const withinClauseText = isEstimatedTtl
    ? "within 5m est."
    : mixed1h
      ? "within the active TTL"
      : only1h
        ? "within 1h"
        : "within 5m";

  const idleWithCost = (cost: number): string =>
    idlePhrase.endsWith(")") ? `${idlePhrase} · ${money(cost)}` : `${idlePhrase} (${money(cost)})`;

  const title = idleDominates
    ? idleCount === health.breaks
      ? `${nf.format(health.breaks)} ${NAMES[health.tool]} cache breaks were ${idleWithCost(health.breakCostUsd)}`
      : `${nf.format(idleCount)} of ${nf.format(health.breaks)} ${NAMES[health.tool]} cache breaks were ${idleWithCost(forensics.idleTtl.costUsd)}`
    : shapeDominates
      ? `${nf.format(shapeCount)} of ${nf.format(health.breaks)} ${NAMES[health.tool]} cache breaks came from prompt/tool changes (${money(forensics.shapeChange.costUsd)})`
      : `Prompt cache broke ${nf.format(health.breaks)} times in ${NAMES[health.tool]}, adding ${money(health.breakCostUsd)} in re-reads`;

  const breakdownClauses: string[] = [];
  if (forensics) {
    if (idleCount > 0) {
      if (isEstimatedTtl) {
        breakdownClauses.push(`${nf.format(idleCount)} followed idle pauses (≥5m est., ${money(forensics.idleTtl.costUsd)})`);
      } else if (mixed1h) {
        breakdownClauses.push(
          `${nf.format(idleCount)} followed idle TTL expirations (${nf.format(idle5mCount)} ≥5m, ${nf.format(idle1hCount)} ≥1h · ${money(forensics.idleTtl.costUsd)})`,
        );
      } else if (only1h) {
        breakdownClauses.push(`${nf.format(idleCount)} followed idle gaps ≥1h (${money(forensics.idleTtl.costUsd)})`);
      } else {
        breakdownClauses.push(`${nf.format(idleCount)} followed idle gaps ≥5m (${money(forensics.idleTtl.costUsd)})`);
      }
    }
    if (shapeCount > 0) breakdownClauses.push(`${nf.format(shapeCount)} followed mid-session prompt/tool shape changes (${money(forensics.shapeChange.costUsd)})`);
    if (activeCount > 0) breakdownClauses.push(`${nf.format(activeCount)} missed ${withinClauseText} (${money(forensics.activeMiss.costUsd)})`);
  }
  const causeNote = breakdownClauses.length > 0
    ? `${breakdownClauses.join("; ")}.`
    : health.tool === "claude"
      ? "This usually happens when a session sits idle past the 5m/1h cache TTL, or when tools/system prompts change mid-session."
      : "This usually happens after idle pauses past the prefix cache window, or when system instructions or active tools change mid-session.";

  const evidence: { label: string; value: string }[] = [
    { label: "Warm → cold breaks", value: `${nf.format(health.breaks)} ${health.breaks === 1 ? "turn" : "turns"} · ${money(health.breakCostUsd)}` },
  ];
  if (forensics) {
    if (idleCount > 0) {
      const idleEvLabel = isEstimatedTtl
        ? "Idle pauses (≥5m est.)"
        : mixed1h
          ? "Idle TTL expirations (5m/1h)"
          : only1h
            ? "Idle pauses (≥1h)"
            : "Idle pauses (≥5m)";
      const idleEvVal = mixed1h
        ? `${nf.format(idleCount)} (${nf.format(idle5mCount)} ≥5m, ${nf.format(idle1hCount)} ≥1h · ${money(forensics.idleTtl.costUsd)})`
        : `${nf.format(idleCount)} (${money(forensics.idleTtl.costUsd)})`;
      evidence.push({ label: idleEvLabel, value: idleEvVal });
    }
    if (shapeCount > 0) evidence.push({ label: `Prefix/tool changes (${withinWindowLabel})`, value: `${nf.format(shapeCount)} (${money(forensics.shapeChange.costUsd)})` });
    if (activeCount > 0) evidence.push({ label: `Active misses (${withinWindowLabel})`, value: `${nf.format(activeCount)} (${money(forensics.activeMiss.costUsd)})` });
    if (forensics.medianGapMs !== null && forensics.p90GapMs !== null) {
      evidence.push({ label: "Gap before break", value: `median ${formatGap(forensics.medianGapMs)} · p90 ${formatGap(forensics.p90GapMs)}` });
    }
  }
  evidence.push({ label: "Overall prompt-cache hit rate", value: `${Math.round(health.hitRate * 100)}%` });
  if (forensics?.worstBreak) {
    const w = forensics.worstBreak;
    const worstCause =
      w.cause !== "idle_ttl"
        ? CAUSE_LABEL[w.cause]
        : (w.ttlEstimated ?? isEstimatedTtl)
          ? "idle ≥5m est."
          : (w.ttlMs ?? IDLE_TTL_MS) >= IDLE_TTL_1H_MS
            ? "idle ≥1h"
            : "idle ≥5m";
    evidence.push({
      label: "Largest single break",
      value: `${thousands(w.prevCtx)} token prefix · ${money(w.extraUsd)} after ${formatGap(w.gapMs)} (${worstCause}) · ${basename(w.project)}, ${day(w.ts)}`,
    });
  }

  // Antigravity starts over with a new conversation, not a command.
  const fresh = health.tool === "claude" ? "/clear" : health.tool === "codex" ? "/new" : null;
  // /compact has the model read the whole thread to summarize it, so it is only cheap while the cache is warm.
  const pauseTip = `run /compact before stepping away from a large thread, not after: once the cache expires, /compact re-reads the whole thread at full price too. If you come back to a cold thread and don't need its history, ${fresh ? `start fresh with ${fresh}` : "start a new conversation"}.`;
  const action = idleCount >= shapeCount + activeCount
    ? isEstimatedTtl
      ? `Batch follow-up edits while the prefix cache stays warm, and ${pauseTip}`
      : only1h
        ? `Batch follow-up edits within the hour the cache stays warm, and ${pauseTip}`
        : mixed1h
          ? `Batch follow-up edits while the 5m/1h cache window stays warm, and ${pauseTip}`
          : `Batch follow-up edits within 5 minutes while the cache stays warm, and ${pauseTip}`
    : shapeCount > activeCount
      ? "Avoid toggling MCP servers, tools, or models mid-session — each schema mutation invalidates the cached prefix."
      : "Batch follow-up edits while the cache is warm, avoid toggling MCP servers or models mid-session, and start fresh if you return to a long thread later.";

  return {
    id: `${health.tool}-cache-breaks`,
    tool: health.tool,
    kind: "waste",
    title,
    figure: money(health.breakCostUsd),
    figureNote: idleDominates
      ? `across ${nf.format(health.breaks)} breaks (${nf.format(idleCount)} ${idleShortTag})`
      : `across ${nf.format(health.breaks)} cache ${health.breaks === 1 ? "break" : "breaks"}`,
    summary: `On ${nf.format(health.breaks)} warm ${NOUNS[health.tool]} (over ${thousands(CACHE_BREAK_MIN_CTX)} tokens of context), more than half the cached prefix had to be re-read at full price. ${causeNote}`,
    evidence,
    action,
    command: fresh,
  };
}

function toolBloatFinding(tool: Tool, bloat: readonly ToolCallBloat[]): Finding | null {
  const mine = bloat.filter((b) => b.tool === tool);
  if (mine.length === 0) return null;
  const totalAdded = mine.reduce((a, b) => a + b.addedTokens, 0);
  const top = mine[0]!;
  if (top.calls < 3 || top.addedTokens < 20_000 || totalAdded <= 0 || top.addedTokens / totalAdded < 0.25) return null;
  const tip = /bash|command|shell|exec/i.test(top.name)
    ? "Pipe verbose test and build logs through `tail` or quiet flags so full terminal dumps don't stay in context for every later turn."
    : /read|file|view/i.test(top.name)
      ? "Read targeted line ranges instead of whole files so unrelated code isn't re-read on every subsequent turn."
      : /grep|search|find/i.test(top.name)
        ? "Narrow search paths and file globs so giant match lists don't bloat the conversation window."
        : "Keep this tool's outputs compact — anything returned here is re-read on every remaining turn of the session.";
  return {
    id: `${tool}-tool-bloat`,
    tool,
    kind: "lever",
    title: `${top.name} added ${thousands(top.addedTokens)} tokens of context in ${NAMES[tool]}`,
    figure: thousands(top.avgAddedTokens),
    figureNote: "tokens added per call",
    summary: `${top.name} drove ${share(top.addedTokens, totalAdded)} of tracked context growth across ${nf.format(top.calls)} calls in ${NAMES[tool]}. Every token a tool dumps into the conversation is re-read on every turn that follows.`,
    evidence: mine.slice(0, 4).map((b) => ({
      label: b.name,
      value: `${thousands(b.addedTokens)} tokens · ${nf.format(b.calls)} calls (${thousands(b.avgAddedTokens)}/call)`,
    })),
    action: tip,
    command: null,
  };
}

function subagentFinding(summary: SubagentSummary, totalToolUsd: number): Finding | null {
  if (summary.events < 5 || summary.valueUsd <= 0 || totalToolUsd <= 0 || summary.shareOfValue < 0.15) return null;
  const heavy = summary.shareOfValue >= 0.35;
  return {
    id: `${summary.tool}-subagents`,
    tool: summary.tool,
    kind: heavy ? "lever" : "info",
    title: `Subagents accounted for ${share(summary.valueUsd, totalToolUsd)} of your ${NAMES[summary.tool]} work`,
    figure: money(summary.valueUsd),
    figureNote: `${share(summary.valueUsd, totalToolUsd)} of ${NAMES[summary.tool]} value`,
    summary: `${nf.format(summary.sessions)} subagent ${summary.sessions === 1 ? "session" : "sessions"} ran ${nf.format(summary.events)} ${NOUNS[summary.tool]} (${thousands(summary.tokens)} tokens). Subagents isolate context from the main thread, but fan-out on flagship models adds up fast.`,
    evidence: [
      { label: "Subagent sessions", value: nf.format(summary.sessions) },
      { label: `Subagent ${NOUNS[summary.tool]}`, value: nf.format(summary.events) },
      { label: "Subagent value", value: `${money(summary.valueUsd)} of ${money(totalToolUsd)}` },
    ],
    action: heavy
      ? "Route read-only research and browser subagents to faster, smaller models (such as Flash or Sonnet) instead of inheriting flagship models."
      : null,
    command: null,
  };
}

/** The five hours of the day (wrapping past midnight) with the most Claude Code value. */
function busiestHours(events: readonly UsageEvent[]): { start: number; share: number } | null {
  const hours = new Array<number>(24).fill(0);
  for (const e of events) if (e.tool === "claude") hours[new Date(e.ts).getHours()]! += e.valueUsd ?? 0;
  const total = hours.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  let best = { start: 0, value: -1 };
  for (let s = 0; s < 24; s++) {
    let v = 0;
    for (let i = 0; i < 5; i++) v += hours[(s + i) % 24]!;
    if (v > best.value) best = { start: s, value: v };
  }
  return { start: best.start, share: best.value / total };
}

function rhythmFinding(events: readonly UsageEvent[]): Finding | null {
  const claude = events.filter((e) => e.tool === "claude");
  const days = new Set(claude.map((e) => new Date(e.ts).toDateString()));
  const busy = busiestHours(claude);
  if (!busy || days.size < 3 || busy.share < 0.4) return null;
  return {
    id: "claude-rhythm",
    tool: "claude",
    kind: "lever",
    title: `Your busiest five hours are ${clock(busy.start)} to ${clock(busy.start + 5)}`,
    figure: `${Math.round(busy.share * 100)}%`,
    figureNote: "of your Claude Code work",
    summary: "Claude Code's 5-hour window starts with your first message. When one window has to cover your whole busy stretch, a heavy session can run out of it partway.",
    evidence: [
      { label: "Busiest stretch", value: `${clock(busy.start)} – ${clock(busy.start + 5)}` },
      { label: "Days with use", value: `${days.size}` },
    ],
    action: `If you hit the limit then, send a short first message around ${clock(busy.start - 2)}. That window ends partway through your busy stretch, and the rest gets a fresh one.`,
    command: null,
  };
}

function codexPaceFinding(t: ToolReport): Finding | null {
  const w = t.windows.find((x) => x.kind === "reported" && x.open && x.label === "Weekly limit") ?? t.windows.find((x) => x.kind === "reported" && x.open);
  if (!w || w.usedPercent === null || w.resetsAt === null) return null;
  const resets = new Date(w.resetsAt).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
  if (w.limitAt !== null) {
    return {
      id: "codex-pace",
      tool: "codex",
      kind: "waste",
      title: `On pace to run out of Codex's ${w.label.toLowerCase()} before it resets`,
      figure: `${Math.round(w.usedPercent)}%`,
      figureNote: `used, with ${Math.round(w.elapsedPercent ?? 0)}% of the window gone`,
      summary: `At the pace so far, it runs out ${new Date(w.limitAt).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}. It resets ${resets}.`,
      evidence: [{ label: "Resets", value: resets }],
      action: "Move routine work to a smaller model with /model until it resets.",
      command: "/model",
    };
  }
  if (w.projectedPercent !== null && (w.elapsedPercent ?? 0) >= 60 && w.projectedPercent < 60) {
    return {
      id: "codex-pace",
      tool: "codex",
      kind: "info",
      title: `About ${Math.round(100 - w.projectedPercent)}% of this Codex ${w.label.toLowerCase()} will go unused`,
      figure: `${Math.round(w.usedPercent)}%`,
      figureNote: `used, with ${Math.round(w.elapsedPercent ?? 0)}% of the window gone`,
      summary: `It resets ${resets}. There's room for a bigger job before then.`,
      evidence: [{ label: "Resets", value: resets }],
      action: null,
      command: null,
    };
  }
  return null;
}

const ORDER: Record<FindingKind, number> = { waste: 0, lever: 1, value: 2, info: 3 };

export interface InsightsOptions {
  /** Called with each turn that re-read its cached prefix, so a timeline can place the cost without a second pass. */
  onBreak?: (event: UsageEvent, extraUsd: number, lostTokens: number) => void;
  payloads?: PayloadRecords;
  claudeSchemas?: readonly ClaudeSessionShapeRecord[];
  /** Keep each agent's own top sessions, by dollars and by tokens, rather than the costliest overall. */
  sessionsPerAgent?: boolean;
  from?: number;
  to?: number;
}

export function buildInsights(
  inRange: readonly UsageEvent[],
  tools: readonly ToolReport[],
  short: (path: string) => string,
  options: InsightsOptions = {},
): Insights {
  const analysis = analyzeSessions(inRange, short, options);
  const payloadBloat = analyzePayloadBloat(inRange, options.payloads, short);
  const schemaTax = analyzeSchemaTax(inRange, options.claudeSchemas, {
    ...(options.from !== undefined ? { from: options.from } : {}),
    ...(options.to !== undefined ? { to: options.to } : {}),
  });
  const workflow = analyzeWorkflowMetrics(inRange, short);
  const errorClusters = analyzeErrorClusters(inRange);
  const subagentRouting = analyzeSubagentRouting(inRange, modelName);
  const findings: Finding[] = [];
  const codex = tools.find((t) => t.tool === "codex");
  const forensicsByTool = new Map(analysis.cacheForensics.map((f) => [f.tool, f]));
  const candidates: (Finding | null)[] = [];
  for (const health of analysis.cacheHealth) {
    candidates.push(cacheBreakFinding(health, forensicsByTool.get(health.tool)));
  }
  candidates.push(
    ...errorClusterFindings(errorClusters, money),
    codex ? codexPaceFinding(codex) : null,
    schemaTaxFinding(schemaTax),
  );
  for (const agent of payloadBloat.byAgent) {
    candidates.push(payloadBloatFinding(agent, payloadBloat.byTool));
  }
  for (const tool of ["claude", "codex", "antigravity"] as const) {
    candidates.push(toolBloatFinding(tool, analysis.toolBloat));
  }
  candidates.push(
    subagentRoutingFinding(subagentRouting),
    modelMixFinding(inRange),
    antigravityModelMixFinding(inRange),
    contextFinding("claude", inRange, short),
    contextFinding("codex", inRange, short),
    contextFinding("antigravity", inRange, short),
    ...waitTimeFindings(workflow.waitTime, NAMES, modelName),
  );
  for (const sub of analysis.subagents) {
    const toolTotal = tools.find((t) => t.tool === sub.tool)?.totals.valueUsd ?? 0;
    candidates.push(subagentFinding(sub, toolTotal));
  }
  candidates.push(
    rhythmFinding(inRange),
    cacheFinding("claude", inRange),
    cacheFinding("codex", inRange),
    cacheFinding("antigravity", inRange),
  );
  for (const t of tools) {
    candidates.push(planFinding(t));
  }
  for (const f of candidates) {
    if (f) findings.push(f);
  }
  // Actionable diagnostics first (waste, then levers), with background *-plan cards ranked after diagnostic findings of the same kind.
  findings.sort(
    (a, b) =>
      ORDER[a.kind] - ORDER[b.kind] ||
      Number(a.id.endsWith("-plan")) - Number(b.id.endsWith("-plan")),
  );

  const rhythm = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const rhythmTokens = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  for (const e of inRange) {
    const d = new Date(e.ts);
    rhythm[(d.getDay() + 6) % 7]![d.getHours()]! += e.valueUsd ?? 0;
    rhythmTokens[(d.getDay() + 6) % 7]![d.getHours()]! += totalTokensOf(e);
  }

  return {
    findings,
    rhythm,
    rhythmTokens,
    windows: fiveHourBlocks(inRange.filter((e) => e.tool === "claude")).map(({ start, valueUsd, tokens }) => ({ start, valueUsd, tokens })),
    sessions: analysis.sessions,
    cacheHealth: analysis.cacheHealth,
    cacheForensics: analysis.cacheForensics,
    toolBloat: analysis.toolBloat,
    subagents: analysis.subagents,
    payloadBloat,
    schemaTax,
    waitTime: workflow.waitTime,
    byBranch: workflow.byBranch,
    hotFiles: workflow.hotFiles,
    errorClusters,
    subagentRouting,
  };
}

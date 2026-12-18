import type { Tool, UsageEvent } from "../usage.ts";
import type { Finding } from "../usage-insights.ts";

export type ErrorCategory = "exit_nonzero" | "permission_denied" | "not_found" | "timeout" | "mcp_error" | "other";

export interface ErrorAttribution {
  name: string;
  category: ErrorCategory;
}

export interface SubagentLaunch {
  model: string;
  typeName: string;
}

export interface ErrorCluster {
  tool: Tool;
  name: string;
  errors: number;
  recoveryTurns: number;
  recoveryUsd: number;
  /** Tokens sent or written at full price on the turns spent recovering: input, output and cache writes, not cache reads. */
  recoveryTokens: number;
  retryStreaks: number;
  maxRetryStreak: number;
  dominantCategory: ErrorCategory;
  categories: Partial<Record<ErrorCategory, number>>;
}

export interface RetryStreak {
  tool: Tool;
  session: string;
  name: string;
  turns: number;
  recoveryUsd: number;
  recoveryTokens: number;
}

export interface ErrorAgentSummary {
  tool: Tool;
  totalTurns: number;
  errorTurns: number;
  errorRate: number;
  totalErrors: number;
  recoveryTurns: number;
  recoveryUsd: number;
  recoveryTokens: number;
  retryStreaks: number;
}

export interface ErrorClustersReport {
  /** Recurring error clusters (>= 5 errors on the same tool), sorted by count then recovery USD. */
  clusters: ErrorCluster[];
  /** Per-agent error summary (total turns, error turns, error rate, recovery cost, retry streaks). */
  byTool: ErrorAgentSummary[];
  /** Consecutive retry loops (>= 3 consecutive error turns on the same tool in a session). */
  retryStreaks: RetryStreak[];
  totalErrors: number;
  totalRecoveryTurns: number;
  totalRecoveryUsd: number;
  totalRecoveryTokens: number;
}

export type ModelTier = "flagship" | "mid" | "fast" | "unknown";

export interface SubagentLaunchModelCount {
  model: string;
  count: number;
  share: number;
}

export interface SubagentLaunchTypeSummary {
  typeName: string;
  total: number;
  inheritCount: number;
  inheritShare: number;
  byModel: Record<string, number>;
}

export interface AntigravityLaunchRouting {
  total: number;
  inheritCount: number;
  flashCount: number;
  flashLiteCount: number;
  proCount: number;
  otherCount: number;
  inheritShare: number;
  byModel: SubagentLaunchModelCount[];
  byTypeName: SubagentLaunchTypeSummary[];
}

export interface SubagentModelDistribution {
  model: string;
  label: string;
  tier: ModelTier;
  sessions: number;
  events: number;
  tokens: number;
  valueUsd: number;
  shareOfValue: number;
  shareOfEvents: number;
}

export interface ClaudeSubagentRouting {
  sessions: number;
  events: number;
  tokens: number;
  valueUsd: number;
  flagshipShare: number;
  byModel: SubagentModelDistribution[];
}

export interface ToolModelTierSummary {
  tool: Tool;
  mainEvents: number;
  mainValueUsd: number;
  mainFlagshipShare: number;
  subagentEvents: number;
  subagentValueUsd: number;
  subagentTokens: number;
  subagentFlagshipTokens: number;
  subagentFlagshipShare: number;
}

export interface SubagentRoutingReport {
  antigravityLaunches: AntigravityLaunchRouting;
  claudeSubagents: ClaudeSubagentRouting;
  byTool: ToolModelTierSummary[];
}

const NAMES: Record<Tool, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" };
const NOUNS: Record<Tool, string> = { claude: "replies", codex: "responses", antigravity: "turns" };
const nf = new Intl.NumberFormat("en-US");

const RECURRING_ERROR_MIN = 5;
const RETRY_STREAK_MIN = 3;
const WASTE_USD_THRESHOLD = 10;
const SUBAGENT_LAUNCH_MIN = 5;
const INHERIT_SHARE_MIN = 0.5;

const CATEGORY_ORDER: readonly ErrorCategory[] = [
  "exit_nonzero",
  "permission_denied",
  "not_found",
  "timeout",
  "mcp_error",
  "other",
];

const MAX_ERROR_CLASSIFY_CHARS = 8192;
const TIMEOUT_RE = /\btimed?\s*out\b|ETIMEDOUT|ESOCKETTIMEDOUT|deadline exceeded|timeout exceeded/i;
const PERMISSION_RE =
  /EPERM:|EACCES:|permission denied|operation not permitted|access denied|unauthorized|\b401\b|\b403\b|sandbox.{0,80}(?:block|denied|not permitted)|BypassSandbox|requires.{0,80}permission|user.{0,80}declined/i;
const STRICT_NOT_FOUND_RE = /ENOENT:|no such file or directory|command not found|executable.{0,80}not found/i;
const GENERAL_NOT_FOUND_RE = /\bnot found\b|does not exist|cannot find|\b404\b|module not found/i;
const EXIT_NONZERO_RE = /Command exited with code [1-9]|exit(?:ed)? (?:with )?(?:status |code )?[1-9]|non-zero exit|\bFAIL\s+/im;
const MCP_TEXT_RE = /\bmcp\b.{0,80}(?:error|fail|disconnect|unavailable)|server.{0,80}disconnected/i;

/** Maps a tool error onto a safe category enum; raw error text is never retained. */
export function categorizeToolError(toolName: string, errorText: string, isMcp = false): ErrorCategory {
  const sample = errorText.length > MAX_ERROR_CLASSIFY_CHARS ? errorText.slice(0, MAX_ERROR_CLASSIFY_CHARS) : errorText;
  if (TIMEOUT_RE.test(sample)) return "timeout";
  if (PERMISSION_RE.test(sample)) return "permission_denied";
  if (STRICT_NOT_FOUND_RE.test(sample)) return "not_found";
  const mcpTool = isMcp || toolName === "call_mcp_tool" || toolName.startsWith("mcp__") || toolName.startsWith("mcp_");
  if (mcpTool) return "mcp_error";
  if (GENERAL_NOT_FOUND_RE.test(sample)) return "not_found";
  if (EXIT_NONZERO_RE.test(sample)) return "exit_nonzero";
  if (MCP_TEXT_RE.test(sample)) return "mcp_error";
  return "other";
}

/** Classifies a model id into flagship, mid, or fast tier for empirical routing analysis. */
export function classifyModelTier(model: string | null): ModelTier {
  if (!model) return "unknown";
  const m = model.toLowerCase().replace(/^(?:anthropic|openai|google|models)[./:]/, "");
  if (/(?:^|[-_/])(opus|fable|mythos)(?:$|[-_/])|gemini-4-(?:carbon|neon)|gemini-3(?:\.\d+)?-pro|gemini-2\.5-pro|(?:-pro|-astra)(?:$|[-_/])|^gpt-6/.test(m)) {
    return "flagship";
  }
  if (/(?:^|[-_/])(mini|nano|haiku|flash)(?:$|[-_/])/.test(m)) return "fast";
  if (/(?:^|[-_/])(sonnet|hydrogen)(?:$|[-_/])|^gpt-5|^o3(?:$|[-_/])/.test(m)) return "mid";
  return "unknown";
}

function dominantCategoryOf(counts: Partial<Record<ErrorCategory, number>>): ErrorCategory {
  let best: ErrorCategory = "other";
  let bestCount = -1;
  for (const cat of CATEGORY_ORDER) {
    const n = counts[cat] ?? 0;
    if (n > bestCount) {
      bestCount = n;
      best = cat;
    }
  }
  return best;
}

/**
 * Analyzes per-turn tool error attributions across sessions to detect recurring error clusters
 * (>= 5 errors on the same tool) and consecutive retry streaks (>= 3 error turns in a row).
 */
export function analyzeErrorClusters(events: readonly UsageEvent[]): ErrorClustersReport {
  const bySession = new Map<string, UsageEvent[]>();
  for (const e of events) {
    const key = `${e.tool}\0${e.session}`;
    const list = bySession.get(key);
    if (list) list.push(e);
    else bySession.set(key, [e]);
  }

  const agentMap = new Map<Tool, ErrorAgentSummary>();
  const ensureAgent = (tool: Tool): ErrorAgentSummary => {
    let a = agentMap.get(tool);
    if (!a) {
      a = {
        tool,
        totalTurns: 0,
        errorTurns: 0,
        errorRate: 0,
        totalErrors: 0,
        recoveryTurns: 0,
        recoveryUsd: 0,
        recoveryTokens: 0,
        retryStreaks: 0,
      };
      agentMap.set(tool, a);
    }
    return a;
  };

  interface ToolAcc {
    tool: Tool;
    name: string;
    errors: number;
    recoveryTurns: number;
    recoveryUsd: number;
    recoveryTokens: number;
    retryStreaks: number;
    maxRetryStreak: number;
    categories: Partial<Record<ErrorCategory, number>>;
  }
  const toolMap = new Map<string, ToolAcc>();
  const ensureTool = (tool: Tool, name: string): ToolAcc => {
    const key = `${tool}\0${name}`;
    let t = toolMap.get(key);
    if (!t) {
      t = { tool, name, errors: 0, recoveryTurns: 0, recoveryUsd: 0, recoveryTokens: 0, retryStreaks: 0, maxRetryStreak: 0, categories: {} };
      toolMap.set(key, t);
    }
    return t;
  };

  const retryStreaks: RetryStreak[] = [];
  const flushStreak = (tool: Tool, session: string, name: string, st: { turns: number; recoveryUsd: number; recoveryTokens: number }): void => {
    if (st.turns < RETRY_STREAK_MIN) return;
    ensureAgent(tool).retryStreaks++;
    const acc = ensureTool(tool, name);
    acc.retryStreaks++;
    if (st.turns > acc.maxRetryStreak) acc.maxRetryStreak = st.turns;
    retryStreaks.push({ tool, session, name, turns: st.turns, recoveryUsd: st.recoveryUsd, recoveryTokens: st.recoveryTokens });
  };

  for (const list of bySession.values()) {
    list.sort((a, b) => a.ts - b.ts);
    const first = list[0]!;
    const agent = ensureAgent(first.tool);
    const activeStreaks = new Map<string, { turns: number; recoveryUsd: number; recoveryTokens: number }>();

    for (const e of list) {
      agent.totalTurns++;
      const errs = e.errorTools ?? [];
      const distinctNames = new Set(errs.map((x) => x.name));

      for (const [name, st] of activeStreaks) {
        if (!distinctNames.has(name)) {
          flushStreak(e.tool, e.session, name, st);
          activeStreaks.delete(name);
        }
      }

      if (errs.length === 0) continue;

      const turnUsd = e.valueUsd ?? 0;
      // Cache reads are left out: re-reading the cached context costs a tenth as much, and counting it would let one
      // long conversation's failure outweigh everything else.
      const turnTokens = fullPriceTokensOf(e);
      agent.errorTurns++;
      agent.totalErrors += errs.length;
      agent.recoveryTurns++;
      agent.recoveryUsd += turnUsd;
      agent.recoveryTokens += turnTokens;

      for (const err of errs) {
        const acc = ensureTool(e.tool, err.name);
        acc.errors++;
        acc.categories[err.category] = (acc.categories[err.category] ?? 0) + 1;
      }

      const usdPerTool = distinctNames.size > 0 ? turnUsd / distinctNames.size : 0;
      const tokensPerTool = distinctNames.size > 0 ? turnTokens / distinctNames.size : 0;
      for (const name of distinctNames) {
        const acc = ensureTool(e.tool, name);
        acc.recoveryTurns++;
        acc.recoveryUsd += usdPerTool;
        acc.recoveryTokens += tokensPerTool;
        const cur = activeStreaks.get(name) ?? { turns: 0, recoveryUsd: 0, recoveryTokens: 0 };
        cur.turns++;
        cur.recoveryUsd += usdPerTool;
        cur.recoveryTokens += tokensPerTool;
        activeStreaks.set(name, cur);
      }
    }

    for (const [name, st] of activeStreaks) {
      flushStreak(first.tool, first.session, name, st);
    }
  }

  const byTool = [...agentMap.values()]
    .map((a) => ({ ...a, errorRate: a.totalTurns > 0 ? a.errorTurns / a.totalTurns : 0 }))
    .sort((a, b) => b.totalErrors - a.totalErrors || b.recoveryUsd - a.recoveryUsd || a.tool.localeCompare(b.tool));

  const clusters: ErrorCluster[] = [...toolMap.values()]
    .filter((t) => t.errors >= RECURRING_ERROR_MIN)
    .map((t) => ({
      tool: t.tool,
      name: t.name,
      errors: t.errors,
      recoveryTurns: t.recoveryTurns,
      recoveryUsd: t.recoveryUsd,
      recoveryTokens: t.recoveryTokens,
      retryStreaks: t.retryStreaks,
      maxRetryStreak: t.maxRetryStreak,
      dominantCategory: dominantCategoryOf(t.categories),
      categories: t.categories,
    }))
    .sort((a, b) => b.errors - a.errors || b.recoveryUsd - a.recoveryUsd || a.name.localeCompare(b.name));

  retryStreaks.sort((a, b) => b.turns - a.turns || b.recoveryUsd - a.recoveryUsd || a.name.localeCompare(b.name));

  return {
    clusters,
    byTool,
    retryStreaks,
    totalErrors: byTool.reduce((s, a) => s + a.totalErrors, 0),
    totalRecoveryTurns: byTool.reduce((s, a) => s + a.recoveryTurns, 0),
    totalRecoveryUsd: byTool.reduce((s, a) => s + a.recoveryUsd, 0),
    totalRecoveryTokens: byTool.reduce((s, a) => s + a.recoveryTokens, 0),
  };
}

function adviceForCategory(category: ErrorCategory): string {
  switch (category) {
    case "permission_denied":
      return "Document sandbox constraints and pre-approved safe commands in AGENTS.md / CLAUDE.md so the agent stops hitting permission loops.";
    case "not_found":
      return "Record exact binary names, build scripts, and key paths in AGENTS.md / CLAUDE.md so the agent stops guessing nonexistent files or tools.";
    case "timeout":
      return "Run scoped test subsets or raise timeouts on slow commands so turns stop timing out and retrying with full context.";
    case "mcp_error":
      return "Verify MCP parameters, credentials, and server health — or disable flaky MCP tools that repeatedly fail mid-session.";
    case "exit_nonzero":
      return "Capture exact test/lint invocations and repo quirks in AGENTS.md / CLAUDE.md so future sessions stop burning recovery turns on repeated command failures.";
    default:
      return "Inspect recurring tool failures and add explicit usage guardrails to AGENTS.md / CLAUDE.md.";
  }
}

/** Emits a `lever` (or `waste` if recovery USD >= $10) finding for each coding agent with recurring error clusters. */
export function errorClusterFindings(report: ErrorClustersReport, money: (n: number) => string): Finding[] {
  const out: Finding[] = [];
  // Recovery with no dollars on it ran on a model without a list price. It wasn't free, so say how much there was.
  const cost = (x: { recoveryUsd: number; recoveryTurns: number }): string =>
    x.recoveryUsd > 0 ? `${money(x.recoveryUsd)} recovery` : `${nf.format(x.recoveryTurns)} recovery ${x.recoveryTurns === 1 ? "turn" : "turns"}`;
  for (const agent of report.byTool) {
    const mine = report.clusters.filter((c) => c.tool === agent.tool);
    if (mine.length === 0) continue;
    const top = mine[0]!;
    const kind = agent.recoveryUsd >= WASTE_USD_THRESHOLD ? "waste" : "lever";
    const title =
      mine.length === 1
        ? `${top.name} failed ${nf.format(top.errors)} times in ${NAMES[agent.tool]} (${cost(agent)})`
        : `${nf.format(mine.length)} tools hit recurring errors in ${NAMES[agent.tool]} (${cost(agent)})`;
    const streakClause =
      agent.retryStreaks > 0
        ? `, including ${nf.format(agent.retryStreaks)} consecutive retry ${agent.retryStreaks === 1 ? "streak" : "streaks"} of 3+ turns`
        : "";
    const evidence = mine.slice(0, 4).map((c) => ({
      label: c.name,
      value: `${nf.format(c.errors)} errors (${c.dominantCategory}) · ${cost(c)}`,
    }));
    if (agent.retryStreaks > 0) {
      evidence.push({ label: "Retry streaks (3+ turns)", value: nf.format(agent.retryStreaks) });
    }
    out.push({
      id: `${agent.tool}-error-clusters`,
      tool: agent.tool,
      kind,
      title,
      figure: agent.recoveryUsd > 0 ? money(agent.recoveryUsd) : `${nf.format(agent.recoveryTurns)} turns`,
      figureNote: `across ${nf.format(agent.totalErrors)} tool errors (${(agent.errorRate * 100).toFixed(1)}% of ${NOUNS[agent.tool]})`,
      summary: `Recurring failures clustered on ${top.name} (${nf.format(top.errors)} errors, mostly ${top.dominantCategory}, ${cost(top)})${streakClause}. Repeated failures waste recovery turns and bloat context.`,
      evidence,
      action: adviceForCategory(top.dominantCategory),
      command: null,
    });
  }
  return out;
}

/** Tokens a turn paid full price for: everything but cache reads. */
const fullPriceTokensOf = (e: UsageEvent): number => e.usage.input + e.usage.output + e.usage.cacheWrite5m + e.usage.cacheWrite1h;

const tokensOf = (e: UsageEvent): number =>
  e.usage.input + e.usage.output + e.usage.cacheRead + e.usage.cacheWrite5m + e.usage.cacheWrite1h;

/**
 * Analyzes Antigravity `invoke_subagent` model choices (and TypeName breakdown) alongside
 * Claude Code subagent model distribution and per-tool main vs. subagent flagship usage.
 */
export function analyzeSubagentRouting(events: readonly UsageEvent[], formatModelName: (m: string | null) => string): SubagentRoutingReport {
  let agTotal = 0;
  let inheritCount = 0;
  let flashCount = 0;
  let flashLiteCount = 0;
  let proCount = 0;
  let otherCount = 0;
  const agModelCounts = new Map<string, number>();
  const agTypeMap = new Map<string, { total: number; inheritCount: number; byModel: Map<string, number> }>();

  const ccSubMap = new Map<string, { sessions: Set<string>; events: number; tokens: number; valueUsd: number }>();
  const ccAllSessions = new Set<string>();
  let ccTotalEvents = 0;
  let ccTotalTokens = 0;
  let ccTotalUsd = 0;
  let ccFlagshipUsd = 0;

  const toolTierMap = new Map<
    Tool,
    { mainEvents: number; mainUsd: number; mainFlagshipUsd: number; subEvents: number; subUsd: number; subFlagshipUsd: number; subTokens: number; subFlagshipTokens: number }
  >();

  for (const e of events) {
    const tier = classifyModelTier(e.model);
    const usd = e.valueUsd ?? 0;
    const tt = toolTierMap.get(e.tool) ?? {
      mainEvents: 0,
      mainUsd: 0,
      mainFlagshipUsd: 0,
      subEvents: 0,
      subUsd: 0,
      subFlagshipUsd: 0,
      subTokens: 0,
      subFlagshipTokens: 0,
    };
    if (e.isSubagent) {
      tt.subEvents++;
      tt.subUsd += usd;
      tt.subTokens += tokensOf(e);
      if (tier === "flagship") {
        tt.subFlagshipUsd += usd;
        tt.subFlagshipTokens += tokensOf(e);
      }
    } else {
      tt.mainEvents++;
      tt.mainUsd += usd;
      if (tier === "flagship") tt.mainFlagshipUsd += usd;
    }
    toolTierMap.set(e.tool, tt);

    if (e.tool === "antigravity" && e.subagentLaunches) {
      for (const launch of e.subagentLaunches) {
        const model = launch.model.trim().toLowerCase() || "inherit";
        const typeName = launch.typeName.trim() || "unknown";
        agTotal++;
        if (model === "inherit") inheritCount++;
        else if (model === "flash") flashCount++;
        else if (model === "flash_lite" || model === "flash-lite") flashLiteCount++;
        else if (model === "pro") proCount++;
        else otherCount++;

        agModelCounts.set(model, (agModelCounts.get(model) ?? 0) + 1);
        const typeEntry = agTypeMap.get(typeName) ?? { total: 0, inheritCount: 0, byModel: new Map<string, number>() };
        typeEntry.total++;
        if (model === "inherit") typeEntry.inheritCount++;
        typeEntry.byModel.set(model, (typeEntry.byModel.get(model) ?? 0) + 1);
        agTypeMap.set(typeName, typeEntry);
      }
    }

    if (e.tool === "claude" && e.isSubagent) {
      const model = e.model ?? "(unknown model)";
      const toks = tokensOf(e);
      ccAllSessions.add(e.session);
      ccTotalEvents++;
      ccTotalTokens += toks;
      ccTotalUsd += usd;
      if (tier === "flagship") ccFlagshipUsd += usd;
      const cur = ccSubMap.get(model) ?? { sessions: new Set<string>(), events: 0, tokens: 0, valueUsd: 0 };
      cur.sessions.add(e.session);
      cur.events++;
      cur.tokens += toks;
      cur.valueUsd += usd;
      ccSubMap.set(model, cur);
    }
  }

  const agByModel: SubagentLaunchModelCount[] = [...agModelCounts.entries()]
    .map(([model, count]) => ({ model, count, share: agTotal > 0 ? count / agTotal : 0 }))
    .sort((a, b) => b.count - a.count || a.model.localeCompare(b.model));

  const agByTypeName: SubagentLaunchTypeSummary[] = [...agTypeMap.entries()]
    .map(([typeName, t]) => {
      const byModel: Record<string, number> = {};
      for (const [m, count] of t.byModel) {
        if (m === "__proto__" || m === "constructor" || m === "prototype") continue;
        byModel[m] = count;
      }
      return {
        typeName,
        total: t.total,
        inheritCount: t.inheritCount,
        inheritShare: t.total > 0 ? t.inheritCount / t.total : 0,
        byModel,
      };
    })
    .sort((a, b) => b.total - a.total || b.inheritCount - a.inheritCount || a.typeName.localeCompare(b.typeName));

  const ccByModel: SubagentModelDistribution[] = [...ccSubMap.entries()]
    .map(([model, cur]) => ({
      model,
      label: formatModelName(model === "(unknown model)" ? null : model),
      tier: classifyModelTier(model === "(unknown model)" ? null : model),
      sessions: cur.sessions.size,
      events: cur.events,
      tokens: cur.tokens,
      valueUsd: cur.valueUsd,
      shareOfValue: ccTotalUsd > 0 ? cur.valueUsd / ccTotalUsd : 0,
      shareOfEvents: ccTotalEvents > 0 ? cur.events / ccTotalEvents : 0,
    }))
    .sort((a, b) => b.valueUsd - a.valueUsd || b.events - a.events || a.model.localeCompare(b.model));

  const byTool: ToolModelTierSummary[] = [...toolTierMap.entries()]
    .map(([tool, t]) => ({
      tool,
      mainEvents: t.mainEvents,
      mainValueUsd: t.mainUsd,
      mainFlagshipShare: t.mainUsd > 0 ? t.mainFlagshipUsd / t.mainUsd : 0,
      subagentEvents: t.subEvents,
      subagentValueUsd: t.subUsd,
      subagentTokens: t.subTokens,
      subagentFlagshipTokens: t.subFlagshipTokens,
      subagentFlagshipShare: t.subUsd > 0 ? t.subFlagshipUsd / t.subUsd : 0,
    }))
    .sort((a, b) => a.tool.localeCompare(b.tool));

  return {
    antigravityLaunches: {
      total: agTotal,
      inheritCount,
      flashCount,
      flashLiteCount,
      proCount,
      otherCount,
      inheritShare: agTotal > 0 ? inheritCount / agTotal : 0,
      byModel: agByModel,
      byTypeName: agByTypeName,
    },
    claudeSubagents: {
      sessions: ccAllSessions.size,
      events: ccTotalEvents,
      tokens: ccTotalTokens,
      valueUsd: ccTotalUsd,
      flagshipShare: ccTotalUsd > 0 ? ccFlagshipUsd / ccTotalUsd : 0,
      byModel: ccByModel,
    },
    byTool,
  };
}

/** Emits a `lever` finding when >= 5 Antigravity subagent launches occurred and >= 50% used `inherit`. */
export function subagentRoutingFinding(report: SubagentRoutingReport): Finding | null {
  const ag = report.antigravityLaunches;
  if (ag.total < SUBAGENT_LAUNCH_MIN || ag.inheritShare < INHERIT_SHARE_MIN) return null;
  const pct = Math.round(ag.inheritShare * 100);
  const evidence: { label: string; value: string }[] = [
    { label: "Subagent launches", value: nf.format(ag.total) },
    { label: 'Used "inherit"', value: `${nf.format(ag.inheritCount)} (${pct}%)` },
  ];
  for (const t of ag.byTypeName.slice(0, 3)) {
    evidence.push({
      label: `Type: ${t.typeName}`,
      value: `${nf.format(t.total)} total · ${nf.format(t.inheritCount)} inherit`,
    });
  }
  return {
    id: "antigravity-subagent-routing",
    tool: "antigravity",
    kind: "lever",
    title: `${nf.format(ag.inheritCount)} of ${nf.format(ag.total)} Antigravity subagents inherited your flagship model`,
    figure: `${pct}%`,
    figureNote: `used "inherit" instead of "flash"`,
    summary: `Omitting Model or passing "inherit" to invoke_subagent runs child research and file searches on your expensive parent model instead of Flash, multiplying token cost and wait time.`,
    evidence,
    action: 'Pass Model: "flash" (or "flash_lite") to invoke_subagent for research, browser, and read-only tasks, and reserve "inherit" or "pro" for complex edits.',
    command: null,
  };
}

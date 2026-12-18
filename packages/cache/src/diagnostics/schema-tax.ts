import type { Finding } from "../usage-insights.ts";
import type { UsageEvent } from "../usage.ts";

/** Lightweight per-session schema, tool-usage, and attachment stats parsed from Claude Code logs. */
export interface ClaudeSessionShapeRecord {
  session: string;
  /** True when at least one `api-request-shape` line was seen for this session. */
  hasShape?: boolean;
  /** Earliest timestamp observed on shape/tools-used/attachment lines in this session. */
  firstTs: number | null;
  /** Latest timestamp observed on shape/tools-used/attachment lines in this session. */
  lastTs: number | null;
  /** Deduplicated declared tools in this session: tool name -> serialized JSON byte length. */
  declaredTools: Record<string, number>;
  /** Max serialized `shape.system` byte length observed in `api-request-shape`. */
  systemBytes: number;
  /** Tools logged in `tools-used` lines for this session: tool name -> occurrence count. */
  toolsUsed: Record<string, number>;
  /** Attachment sizes without retaining raw attachment payloads. */
  attachments: { ts: number | null; bytes: number }[];
}

export interface McpServerSchemaStat {
  /** MCP server prefix from `mcp__<server>__*`. */
  server: string;
  /** Average number of tools declared by this server per session where present (rounded). */
  declaredTools: number;
  /** Number of Claude Code sessions (with shape records) declaring at least one tool for this server. */
  sessionsPresent: number;
  /** Fraction of sessions (with shape records) declaring this server (0..1). */
  sessionShare: number;
  /** Total calls made to tools belonging to this server across analyzed sessions. */
  calls: number;
  /** Share of all tool calls across analyzed sessions made to this server (0..1). */
  callRate: number;
  /** Average serialized schema bytes per turn for this server across sessions where present. */
  schemaBytesPerTurn: number;
  /** Estimated per-turn schema tokens (`schemaBytesPerTurn / 4`). */
  schemaTokensPerTurn: number;
  /** True when declared in >= 50% of sessions with < 1% tool-call rate (or 0 calls). */
  lowUse: boolean;
}

export interface ClaudeSchemaTax {
  /** Claude Code sessions in range with `api-request-shape` records. */
  sessionsWithShape: number;
  /** Average declared tools per session. */
  avgDeclaredTools: number;
  /** Average declared tools never called per session. */
  avgUnusedTools: number;
  /** Average share (0..1) of declared tools never called per session. */
  avgUnusedShare: number;
  /** Average serialized tool schema bytes per turn across sessions. */
  avgSchemaBytesPerTurn: number;
  /** Estimated per-turn schema tokens (`avgSchemaBytesPerTurn / 4`). */
  avgSchemaTokensPerTurn: number;
  /** Average serialized `shape.system` bytes per turn across sessions. */
  avgSystemBytesPerTurn: number;
  /** Estimated per-turn system prompt tokens (`avgSystemBytesPerTurn / 4`). */
  avgSystemTokensPerTurn: number;
  /** Median Turn-1 context tokens across Claude Code sessions with events in range. */
  medianTurn1ContextTokens: number;
  /** 90th-percentile Turn-1 context tokens across Claude Code sessions with events in range. */
  p90Turn1ContextTokens: number;
  /** Total attachment count in range. */
  attachmentCount: number;
  /** Total attachment bytes in range. */
  attachmentBytes: number;
  /** All MCP servers grouped by `mcp__<server>__*`, ranked by schema tokens/turn descending. */
  mcpServers: McpServerSchemaStat[];
  /** Low-use / dead MCP servers (`sessionShare >= 0.5` and `calls === 0 || callRate < 0.01`), ranked by schema tokens/turn descending. */
  lowUseServers: McpServerSchemaStat[];
}

export interface AntigravitySchemaTax {
  /** Antigravity sessions in range. */
  sessions: number;
  /** Median Turn-1 baseline context tokens (`input_tokens + cache_read_tokens`). */
  medianTurn1ContextTokens: number;
  /** 90th-percentile Turn-1 baseline context tokens. */
  p90Turn1ContextTokens: number;
  /** Total tool calls across Antigravity sessions in range. */
  totalToolCalls: number;
  /** Total MCP tool calls (`mcp_*` and `call_mcp_tool`) in range. */
  mcpCalls: number;
  /** Share of tool calls that are MCP calls (0..1). */
  mcpCallShare: number;
  /** Number of Antigravity sessions that called at least one MCP tool. */
  sessionsWithMcpCalls: number;
  /** Average MCP calls per Antigravity session. */
  avgMcpCallsPerSession: number;
  /** Median MCP calls per Antigravity session. */
  medianMcpCallsPerSession: number;
  /** 90th-percentile MCP calls per Antigravity session. */
  p90McpCallsPerSession: number;
  /** MCP tools invoked in Antigravity, ranked by call count descending. */
  topMcpTools: { name: string; calls: number }[];
  /** MCP servers invoked in Antigravity, ranked by call count descending. */
  topMcpServers?: { server: string; calls: number }[];
}

export interface SchemaTaxSummary {
  claude: ClaudeSchemaTax | null;
  antigravity: AntigravitySchemaTax | null;
}

export interface SchemaTaxOptions {
  from?: number;
  to?: number;
}

const MIN_FINDING_SESSIONS = 3;
const MIN_UNUSED_SHARE = 0.5;
const LOW_USE_SESSION_SHARE = 0.5;
const LOW_USE_CALL_RATE = 0.01;
const nf = new Intl.NumberFormat("en-US");

const thousands = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n));

export function formatSchemaBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, "")} KB`;
  return `${Math.round(bytes)} B`;
}

/** Extracts `<server>` from `mcp__<server>__<tool>`, or null for non-MCP tools. */
export function parseClaudeMcpServer(toolName: string): string | null {
  if (!toolName.startsWith("mcp__")) return null;
  const rest = toolName.slice(5);
  const idx = rest.indexOf("__");
  if (idx <= 0) return null;
  return rest.slice(0, idx);
}

/** True when an Antigravity tool call targets an MCP tool (`mcp_*` or `call_mcp_tool`). */
export function isAntigravityMcpTool(name: string): boolean {
  return name.startsWith("mcp_") || name === "call_mcp_tool";
}

const FORBIDDEN_SERVER_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Extracts `<server>` from Antigravity `call_mcp_tool` `ServerName` arg or `mcp__<server>__<tool>` / `mcp_<server>__<tool>` / `mcp_<server>_<tool>`. */
export function parseAntigravityMcpServer(toolName: string, serverArg?: string | null): string | null {
  if (toolName === "call_mcp_tool") {
    const s = serverArg?.trim() ?? "";
    return s && !FORBIDDEN_SERVER_KEYS.has(s) ? s : null;
  }
  const claudeStyle = parseClaudeMcpServer(toolName);
  if (claudeStyle) return FORBIDDEN_SERVER_KEYS.has(claudeStyle) ? null : claudeStyle;
  if (toolName.startsWith("mcp_")) {
    const rest = toolName.slice(4);
    const dbl = rest.indexOf("__");
    if (dbl > 0 && dbl < rest.length - 2) {
      const srv = rest.slice(0, dbl);
      return FORBIDDEN_SERVER_KEYS.has(srv) ? null : srv;
    }
    const sgl = rest.indexOf("_");
    if (sgl > 0 && sgl < rest.length - 1) {
      const srv = rest.slice(0, sgl);
      return FORBIDDEN_SERVER_KEYS.has(srv) ? null : srv;
    }
  }
  return null;
}

function quantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = Math.max(0, Math.min(1, p)) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function contextOf(e: UsageEvent): number {
  return e.usage.input + e.usage.cacheRead + e.usage.cacheWrite5m + e.usage.cacheWrite1h;
}

function recordInRange(rec: ClaudeSessionShapeRecord, hasEventInRange: boolean, from: number, to: number): boolean {
  if (from === -Infinity && to === Infinity) return true;
  if (hasEventInRange) return true;
  if (rec.lastTs !== null && rec.lastTs >= from && rec.lastTs <= to) return true;
  if (rec.firstTs !== null && rec.firstTs >= from && rec.firstTs <= to) return true;
  return false;
}

export function analyzeClaudeSchemaTax(
  events: readonly UsageEvent[],
  records: readonly ClaudeSessionShapeRecord[],
  options: SchemaTaxOptions = {},
): ClaudeSchemaTax | null {
  const from = options.from ?? -Infinity;
  const to = options.to ?? Infinity;

  const sessionEvents = new Map<string, UsageEvent[]>();
  for (const e of events) {
    if (e.tool !== "claude" || e.ts < from || e.ts > to) continue;
    const list = sessionEvents.get(e.session);
    if (list) list.push(e);
    else sessionEvents.set(e.session, [e]);
  }

  let attachmentCount = 0;
  let attachmentBytes = 0;
  const shapeSessions: {
    session: string;
    declaredTools: [string, number][];
    systemBytes: number;
    callCounts: Map<string, number>;
  }[] = [];

  for (const rec of records) {
    const evs = sessionEvents.get(rec.session);
    const hasEventInRange = evs !== undefined && evs.length > 0;
    const inRangeSession = recordInRange(rec, hasEventInRange, from, to);

    for (const att of rec.attachments) {
      const attInRange = att.ts !== null ? att.ts >= from && att.ts <= to : inRangeSession;
      if (attInRange) {
        attachmentCount++;
        attachmentBytes += att.bytes;
      }
    }

    const declaredEntries = Object.entries(rec.declaredTools);
    const hasShape = rec.hasShape ?? declaredEntries.length > 0;
    if (!hasShape || !inRangeSession) continue;

    // Combine tool_use / server_tool_use from assistant events and tools-used lines without double-counting.
    const eventToolCounts = new Map<string, number>();
    if (evs) {
      for (const e of evs) {
        if (!e.tools) continue;
        for (const name of e.tools) {
          eventToolCounts.set(name, (eventToolCounts.get(name) ?? 0) + 1);
        }
      }
    }
    const callCounts = new Map<string, number>(eventToolCounts);
    for (const [name, usedCount] of Object.entries(rec.toolsUsed)) {
      if (usedCount > 0) {
        callCounts.set(name, Math.max(callCounts.get(name) ?? 0, usedCount));
      }
    }

    shapeSessions.push({
      session: rec.session,
      declaredTools: declaredEntries,
      systemBytes: rec.systemBytes,
      callCounts,
    });
  }

  const sessionsWithShape = shapeSessions.length;
  if (sessionsWithShape === 0 && attachmentCount === 0) return null;

  const turn1Contexts: number[] = [];
  for (const evs of sessionEvents.values()) {
    evs.sort((a, b) => a.ts - b.ts);
    const first = evs[0];
    if (first) turn1Contexts.push(contextOf(first));
  }
  turn1Contexts.sort((a, b) => a - b);

  let sumDeclared = 0;
  let sumUnused = 0;
  let sumUnusedShare = 0;
  let sumSchemaBytes = 0;
  let sumSystemBytes = 0;
  let totalToolCalls = 0;

  const serverMap = new Map<
    string,
    {
      sessionsPresent: number;
      sumDeclaredTools: number;
      sumSchemaBytes: number;
      calls: number;
    }
  >();

  for (const s of shapeSessions) {
    const declaredCount = s.declaredTools.length;
    let unusedCount = 0;
    let schemaBytes = 0;
    const sessionServers = new Map<string, { declaredTools: number; schemaBytes: number }>();

    for (const [name, bytes] of s.declaredTools) {
      schemaBytes += bytes;
      const calls = s.callCounts.get(name) ?? 0;
      if (calls === 0) unusedCount++;

      const server = parseClaudeMcpServer(name);
      if (server) {
        const cur = sessionServers.get(server) ?? { declaredTools: 0, schemaBytes: 0 };
        cur.declaredTools++;
        cur.schemaBytes += bytes;
        sessionServers.set(server, cur);
      }
    }

    const sessionCallsByServer = new Map<string, number>();
    for (const [name, calls] of s.callCounts) {
      totalToolCalls += calls;
      const server = parseClaudeMcpServer(name);
      if (server) {
        sessionCallsByServer.set(server, (sessionCallsByServer.get(server) ?? 0) + calls);
      }
    }

    for (const [server, info] of sessionServers) {
      const agg = serverMap.get(server) ?? {
        sessionsPresent: 0,
        sumDeclaredTools: 0,
        sumSchemaBytes: 0,
        calls: 0,
      };
      agg.sessionsPresent++;
      agg.sumDeclaredTools += info.declaredTools;
      agg.sumSchemaBytes += info.schemaBytes;
      agg.calls += sessionCallsByServer.get(server) ?? 0;
      serverMap.set(server, agg);
    }

    sumDeclared += declaredCount;
    sumUnused += unusedCount;
    sumUnusedShare += declaredCount > 0 ? unusedCount / declaredCount : 0;
    sumSchemaBytes += schemaBytes;
    sumSystemBytes += s.systemBytes;
  }

  const avgDeclaredTools = sessionsWithShape > 0 ? sumDeclared / sessionsWithShape : 0;
  const avgUnusedTools = sessionsWithShape > 0 ? sumUnused / sessionsWithShape : 0;
  const avgUnusedShare = sessionsWithShape > 0 ? sumUnusedShare / sessionsWithShape : 0;
  const avgSchemaBytesPerTurn = sessionsWithShape > 0 ? sumSchemaBytes / sessionsWithShape : 0;
  const avgSystemBytesPerTurn = sessionsWithShape > 0 ? sumSystemBytes / sessionsWithShape : 0;

  const mcpServers: McpServerSchemaStat[] = [...serverMap.entries()]
    .map(([server, agg]) => {
      const sessionShare = sessionsWithShape > 0 ? agg.sessionsPresent / sessionsWithShape : 0;
      const callRate = totalToolCalls > 0 ? agg.calls / totalToolCalls : 0;
      const schemaBytesPerTurn = agg.sessionsPresent > 0 ? agg.sumSchemaBytes / agg.sessionsPresent : 0;
      const schemaTokensPerTurn = schemaBytesPerTurn / 4;
      const lowUse = sessionShare >= LOW_USE_SESSION_SHARE && (agg.calls === 0 || callRate < LOW_USE_CALL_RATE);
      return {
        server,
        declaredTools: agg.sessionsPresent > 0 ? Math.round(agg.sumDeclaredTools / agg.sessionsPresent) : 0,
        sessionsPresent: agg.sessionsPresent,
        sessionShare,
        calls: agg.calls,
        callRate,
        schemaBytesPerTurn,
        schemaTokensPerTurn,
        lowUse,
      };
    })
    .sort(
      (a, b) =>
        b.schemaTokensPerTurn - a.schemaTokensPerTurn ||
        b.sessionsPresent - a.sessionsPresent ||
        b.declaredTools - a.declaredTools ||
        a.server.localeCompare(b.server),
    );

  const lowUseServers = mcpServers.filter((s) => s.lowUse);

  return {
    sessionsWithShape,
    avgDeclaredTools,
    avgUnusedTools,
    avgUnusedShare,
    avgSchemaBytesPerTurn,
    avgSchemaTokensPerTurn: avgSchemaBytesPerTurn / 4,
    avgSystemBytesPerTurn,
    avgSystemTokensPerTurn: avgSystemBytesPerTurn / 4,
    medianTurn1ContextTokens: Math.round(quantile(turn1Contexts, 0.5)),
    p90Turn1ContextTokens: Math.round(quantile(turn1Contexts, 0.9)),
    attachmentCount,
    attachmentBytes,
    mcpServers,
    lowUseServers,
  };
}

export function analyzeAntigravitySchemaTax(events: readonly UsageEvent[]): AntigravitySchemaTax | null {
  const bySession = new Map<string, UsageEvent[]>();
  for (const e of events) {
    if (e.tool !== "antigravity") continue;
    const list = bySession.get(e.session);
    if (list) list.push(e);
    else bySession.set(e.session, [e]);
  }
  if (bySession.size === 0) return null;

  const marksStarts = events.some((e) => e.tool === "antigravity" && e.sessionStart);
  const turn1Contexts: number[] = [];
  const mcpCallsPerSession: number[] = [];
  const mcpToolCounts = new Map<string, number>();
  const mcpServerCounts = new Map<string, number>();
  let totalToolCalls = 0;
  let mcpCalls = 0;
  let sessionsWithMcpCalls = 0;

  for (const list of bySession.values()) {
    list.sort((a, b) => a.ts - b.ts);
    // Antigravity Turn-1 baseline context is input_tokens + cache_read_tokens on the first turn. A conversation that
    // began before the range has no Turn 1 in it; its first turn here already carries history.
    const first = marksStarts ? list.find((e) => e.sessionStart) : list[0];
    if (first) turn1Contexts.push(first.usage.input + first.usage.cacheRead);

    let sessionMcp = 0;
    for (const e of list) {
      if (e.mcpServers) {
        for (const rawSrv of e.mcpServers) {
          const srv = rawSrv.trim();
          if (srv && !FORBIDDEN_SERVER_KEYS.has(srv)) {
            mcpServerCounts.set(srv, (mcpServerCounts.get(srv) ?? 0) + 1);
          }
        }
      }
      if (!e.tools) continue;
      for (const name of e.tools) {
        totalToolCalls++;
        if (isAntigravityMcpTool(name)) {
          mcpCalls++;
          sessionMcp++;
          mcpToolCounts.set(name, (mcpToolCounts.get(name) ?? 0) + 1);
          if (!e.mcpServers) {
            const fallbackServer = parseAntigravityMcpServer(name);
            if (fallbackServer) {
              mcpServerCounts.set(fallbackServer, (mcpServerCounts.get(fallbackServer) ?? 0) + 1);
            }
          }
        }
      }
    }
    if (sessionMcp > 0) sessionsWithMcpCalls++;
    mcpCallsPerSession.push(sessionMcp);
  }

  turn1Contexts.sort((a, b) => a - b);
  mcpCallsPerSession.sort((a, b) => a - b);

  const sessions = bySession.size;
  const topMcpTools = [...mcpToolCounts.entries()]
    .map(([name, calls]) => ({ name, calls }))
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name))
    .slice(0, 10);
  const topMcpServers = [...mcpServerCounts.entries()]
    .map(([server, calls]) => ({ server, calls }))
    .sort((a, b) => b.calls - a.calls || a.server.localeCompare(b.server))
    .slice(0, 10);

  return {
    sessions,
    medianTurn1ContextTokens: Math.round(quantile(turn1Contexts, 0.5)),
    p90Turn1ContextTokens: Math.round(quantile(turn1Contexts, 0.9)),
    totalToolCalls,
    mcpCalls,
    mcpCallShare: totalToolCalls > 0 ? mcpCalls / totalToolCalls : 0,
    sessionsWithMcpCalls,
    avgMcpCallsPerSession: sessions > 0 ? mcpCalls / sessions : 0,
    medianMcpCallsPerSession: quantile(mcpCallsPerSession, 0.5),
    p90McpCallsPerSession: quantile(mcpCallsPerSession, 0.9),
    topMcpTools,
    topMcpServers,
  };
}

export function analyzeSchemaTax(
  events: readonly UsageEvent[],
  claudeRecords: readonly ClaudeSessionShapeRecord[] = [],
  options: SchemaTaxOptions = {},
): SchemaTaxSummary {
  return {
    claude: analyzeClaudeSchemaTax(events, claudeRecords, options),
    antigravity: analyzeAntigravitySchemaTax(events),
  };
}

export function schemaTaxFinding(summary: SchemaTaxSummary): Finding | null {
  const cc = summary.claude;
  if (!cc || cc.sessionsWithShape < MIN_FINDING_SESSIONS || cc.avgUnusedShare < MIN_UNUSED_SHARE) {
    return null;
  }

  const unusedPct = Math.round(cc.avgUnusedShare * 100);
  const avgTools = cc.avgDeclaredTools.toFixed(1).replace(/\.0$/, "");
  const schemaTok = thousands(cc.avgSchemaTokensPerTurn);
  const deadServers = cc.lowUseServers;
  const deadNames = deadServers.slice(0, 5).map((s) => s.server);

  const evidence: { label: string; value: string }[] = [
    {
      label: "Avg declared tools",
      value: `${cc.avgDeclaredTools.toFixed(1)}/session across ${nf.format(cc.sessionsWithShape)} sessions (${unusedPct}% unused)`,
    },
    { label: "Estimated tool schema", value: `~${schemaTok} tokens/turn (${formatSchemaBytes(cc.avgSchemaBytesPerTurn)})` },
  ];
  if (cc.avgSystemBytesPerTurn > 0) {
    evidence.push({ label: "System prompt baseline", value: `~${thousands(cc.avgSystemTokensPerTurn)} tokens/turn` });
  }
  if (cc.attachmentCount > 0) {
    evidence.push({
      label: "Injected attachments",
      value: `${nf.format(cc.attachmentCount)} (${formatSchemaBytes(cc.attachmentBytes)})`,
    });
  }
  for (const s of deadServers.slice(0, 4)) {
    const callsLabel = `${nf.format(s.calls)} ${s.calls === 1 ? "call" : "calls"}`;
    evidence.push({
      label: `MCP: ${s.server}`,
      value: `${s.declaredTools} tools · ${s.sessionsPresent}/${cc.sessionsWithShape} sessions · ${callsLabel} (~${thousands(s.schemaTokensPerTurn)} tok/turn)`,
    });
  }

  const serverNote =
    deadNames.length > 0
      ? ` Low-use MCP servers (${deadNames.join(", ")}) were loaded in ≥50% of sessions with <1% of tool calls.`
      : "";
  const attachmentNote =
    cc.attachmentCount > 0
      ? ` Sessions also injected ${nf.format(cc.attachmentCount)} attachments (${formatSchemaBytes(cc.attachmentBytes)}).`
      : "";

  const action =
    deadNames.length > 0
      ? `Disable unused MCP servers per project (${deadNames.join(", ")}) in Claude Code MCP config so their tool schemas aren't sent on every turn.`
      : "Disable unused MCP servers per project in Claude Code so their tool schemas aren't sent on every turn.";

  return {
    id: "claude-schema-tax",
    tool: "claude",
    kind: "lever",
    title: `${unusedPct}% of declared Claude Code tools went unused per session`,
    figure: `${unusedPct}%`,
    figureNote: `of ${avgTools} declared tools unused`,
    summary: `Claude Code sessions declared an average of ${cc.avgDeclaredTools.toFixed(1)} tools (~${schemaTok} schema tokens/turn), and ${unusedPct}% were never called once.${serverNote}${attachmentNote}`,
    evidence,
    action,
    command: "/mcp",
  };
}

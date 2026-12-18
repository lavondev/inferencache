import { describe, expect, it } from "vitest";
import {
  createFileParseHealth,
  formatParseHealthLine,
  hasUsageSignal,
  isKnownRecordType,
  KNOWN_RECORD_TYPES,
  MAX_REPORTED_UNKNOWN_TYPES,
  MAX_UNKNOWN_TYPE_LENGTH,
  MAX_UNKNOWN_TYPES_PER_FILE,
  recordUnknownType,
  summarizeParseHealth,
  UNKNOWN_TYPE_WARN_THRESHOLD,
  type FileParseHealthState,
} from "../src/diagnostics/parse-health.ts";
import type { Tool } from "../src/usage.ts";

/**
 * Minimal log-line simulator mirroring how UsageReader inspects candidate lines
 * so we can test vendor schema drift end-to-end against real JSONL payloads.
 */
function simulateScanLines(tool: Tool, rawLines: readonly string[]): FileParseHealthState {
  const health = createFileParseHealth();
  for (const line of rawLines) {
    health.totalLines++;
    const usageSignal = hasUsageSignal(line);
    if (!usageSignal && !line.includes('"type"')) continue;
    health.matchedLines++;

    let parsed: Record<string, unknown> | null = null;
    try {
      const val: unknown = JSON.parse(line);
      if (val !== null && typeof val === "object" && !Array.isArray(val)) {
        parsed = val as Record<string, unknown>;
      }
    } catch {
      health.malformedLines++;
      continue;
    }
    if (!parsed) {
      health.malformedLines++;
      continue;
    }

    const recType = parsed["type"];
    if (recType !== undefined && !isKnownRecordType(tool, recType)) {
      recordUnknownType(health, recType);
    }

    let extracted = false;
    if (tool === "claude" && recType === "assistant") {
      const msg = parsed["message"] as Record<string, unknown> | undefined;
      const u = msg?.["usage"] as Record<string, unknown> | undefined;
      const total =
        (typeof u?.["input_tokens"] === "number" ? u["input_tokens"] : 0) +
        (typeof u?.["output_tokens"] === "number" ? u["output_tokens"] : 0) +
        (typeof u?.["cache_read_input_tokens"] === "number" ? u["cache_read_input_tokens"] : 0);
      extracted = total > 0;
    } else if (tool === "codex" && recType === "token_usage_record") {
      const payload = parsed["payload"] as Record<string, unknown> | undefined;
      const u = payload?.["usage"] as Record<string, unknown> | undefined;
      const total =
        (typeof u?.["input_tokens"] === "number" ? u["input_tokens"] : 0) +
        (typeof u?.["output_tokens"] === "number" ? u["output_tokens"] : 0);
      extracted = total > 0;
    } else if (tool === "antigravity" && recType === "PLANNER_RESPONSE") {
      const total =
        (typeof parsed["input_tokens"] === "number" ? parsed["input_tokens"] : 0) +
        (typeof parsed["output_tokens"] === "number" ? parsed["output_tokens"] : 0) +
        (typeof parsed["cache_read_tokens"] === "number" ? parsed["cache_read_tokens"] : 0);
      extracted = total > 0;
    }

    if (usageSignal && !extracted) {
      health.droppedUsageLines++;
    }
  }
  return health;
}

describe("parse-health primitives", () => {
  it("initializes zeroed FileParseHealthState counters", () => {
    const state = createFileParseHealth();
    expect(state).toEqual({
      totalLines: 0,
      matchedLines: 0,
      malformedLines: 0,
      oversizedLines: 0,
      droppedUsageLines: 0,
      unknownTypes: new Map(),
    });
  });

  it("recognizes all documented known record types per tool and rejects cross-tool or invalid values", () => {
    for (const type of [
      "user",
      "assistant",
      "system",
      "summary",
      "file-history-snapshot",
      "queue-operation",
      "progress",
      "api-request",
      "api-request-shape",
      "tools-used",
      "attachment",
    ]) {
      expect(isKnownRecordType("claude", type)).toBe(true);
      expect(KNOWN_RECORD_TYPES.claude.has(type)).toBe(true);
    }

    for (const type of ["session_meta", "turn_context", "response_item", "token_usage_record", "event_msg", "compacted"]) {
      expect(isKnownRecordType("codex", type)).toBe(true);
      expect(KNOWN_RECORD_TYPES.codex.has(type)).toBe(true);
    }

    for (const type of ["PLANNER_RESPONSE", "GENERIC", "ERROR_MESSAGE", "USER_INPUT", "SYSTEM_MESSAGE", "BROWSER_HOST_FACTS"]) {
      expect(isKnownRecordType("antigravity", type)).toBe(true);
      expect(KNOWN_RECORD_TYPES.antigravity.has(type)).toBe(true);
    }

    // Cross-tool and unexpected values
    expect(isKnownRecordType("claude", "PLANNER_RESPONSE")).toBe(false);
    expect(isKnownRecordType("codex", "assistant")).toBe(false);
    expect(isKnownRecordType("antigravity", "token_usage_record")).toBe(false);
    expect(isKnownRecordType("claude", "")).toBe(false);
    expect(isKnownRecordType("claude", null)).toBe(false);
    expect(isKnownRecordType("claude", undefined)).toBe(false);
    expect(isKnownRecordType("claude", 42)).toBe(false);
  });

  it("detects strong usage signals on both strings and Buffers without false positives on conversational 'usage'", () => {
    const positiveSamples = [
      '{"input_tokens":120}',
      '{"output_tokens":45}',
      '{"cache_read_input_tokens":900}',
      '{"cache_read_tokens":500}',
      '{"type":"token_usage_record"}',
      '{"payload":{"type":"token_count"}}',
      '{"info":{"total_token_usage":{}}}',
      '{"info":{"last_token_usage":{}}}',
      '{"type":"PLANNER_RESPONSE"}',
      '{"message":{"usage":{"prompt_tokens":50}}}',
    ];

    for (const sample of positiveSamples) {
      expect(hasUsageSignal(sample)).toBe(true);
      expect(hasUsageSignal(Buffer.from(sample, "utf8"))).toBe(true);
    }

    const negativeSamples = [
      "",
      '{"type":"user","message":{"role":"user","content":"usage please — explain memory usage in node"}}',
      '{"type":"GENERIC","content":"Showing lines 1-10: const \\"usage\\" = 1;"}',
      '{"type":"session_meta","payload":{"id":"sess-1","cwd":"/repo"}}',
      '{"type":"file-history-snapshot","snapshot":{}}',
    ];

    for (const sample of negativeSamples) {
      expect(hasUsageSignal(sample)).toBe(false);
      expect(hasUsageSignal(Buffer.from(sample, "utf8"))).toBe(false);
    }
  });

  it("caps unknownTypes at 32 keys per file, truncates long keys to 64 chars, and blocks prototype-pollution keys", () => {
    const state = createFileParseHealth();

    // Prototype-pollution keys, empty strings, and non-strings must all be ignored
    recordUnknownType(state, "__proto__");
    recordUnknownType(state, "  __proto__  ");
    recordUnknownType(state, "constructor");
    recordUnknownType(state, "\tprototype\n");
    // Boundary padding trick where slicing at 64 chars could expose "__proto__" after trimming
    recordUnknownType(state, `__proto__${" ".repeat(60)}tail`);
    recordUnknownType(state, "");
    recordUnknownType(state, "    ");
    recordUnknownType(state, null);
    recordUnknownType(state, undefined);
    recordUnknownType(state, 999);
    recordUnknownType(state, { type: "bad" });

    expect(state.unknownTypes.size).toBe(0);

    // Long key normalization & truncation to 64 chars
    const overlong = `  ${"x".repeat(90)}  `;
    recordUnknownType(state, overlong);
    expect(state.unknownTypes.get("x".repeat(MAX_UNKNOWN_TYPE_LENGTH))).toBe(1);
    recordUnknownType(state, "x".repeat(75));
    expect(state.unknownTypes.get("x".repeat(MAX_UNKNOWN_TYPE_LENGTH))).toBe(2);

    // Fill up to MAX_UNKNOWN_TYPES_PER_FILE (32 total keys including the truncated key above)
    for (let i = 1; i < MAX_UNKNOWN_TYPES_PER_FILE; i++) {
      recordUnknownType(state, `vendor_event_${i}`);
    }
    expect(state.unknownTypes.size).toBe(MAX_UNKNOWN_TYPES_PER_FILE);

    // Keys beyond 32 are dropped
    for (let extra = 0; extra < 10; extra++) {
      recordUnknownType(state, `overflow_event_${extra}`);
    }
    expect(state.unknownTypes.size).toBe(MAX_UNKNOWN_TYPES_PER_FILE);
    expect(state.unknownTypes.has("overflow_event_0")).toBe(false);

    // Existing keys still increment even when the map is at capacity
    recordUnknownType(state, "vendor_event_1");
    recordUnknownType(state, "  vendor_event_1 ");
    expect(state.unknownTypes.get("vendor_event_1")).toBe(3);
  });
});

describe("summarizeParseHealth & formatParseHealthLine", () => {
  it("reports status 'ok' and 0 warnings on clean logs", () => {
    const claudeHealth = simulateScanLines("claude", [
      JSON.stringify({ type: "user", message: { role: "user", content: "check usage" } }),
      JSON.stringify({
        type: "assistant",
        message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 1200, output_tokens: 300 } },
      }),
    ]);
    const codexHealth = simulateScanLines("codex", [
      JSON.stringify({ type: "session_meta", payload: { id: "c1" } }),
      JSON.stringify({ type: "token_usage_record", payload: { usage: { input_tokens: 800, output_tokens: 200 } } }),
    ]);
    const agHealth = simulateScanLines("antigravity", [
      JSON.stringify({ type: "USER_INPUT", content: "hello" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", input_tokens: 500, cache_read_tokens: 2000, output_tokens: 150 }),
    ]);

    const summary = summarizeParseHealth({
      filesScanned: { claude: 20, codex: 12, antigravity: 10 },
      fileStates: [
        { tool: "claude", health: claudeHealth },
        { tool: "codex", health: codexHealth },
        { tool: "antigravity", health: agHealth },
      ],
    });

    expect(summary.status).toBe("ok");
    expect(summary.filesScanned).toBe(42);
    expect(summary.unreadableFiles).toBe(0);
    expect(summary.malformedLines).toBe(0);
    expect(summary.oversizedLines).toBe(0);
    expect(summary.droppedUsageLines).toBe(0);
    expect(summary.unpricedModels).toEqual([]);
    expect(summary.warnings).toEqual([]);
    expect(summary.byTool.claude.status).toBe("ok");
    expect(summary.byTool.codex.status).toBe("ok");
    expect(summary.byTool.antigravity.status).toBe("ok");

    expect(formatParseHealthLine(summary)).toBe("OK · 42 log files scanned · 0 schema or parse warnings");
    expect(
      formatParseHealthLine(
        summarizeParseHealth({
          filesScanned: { claude: 1 },
          fileStates: [],
        }),
        "claude",
      ),
    ).toBe("OK · 1 log file scanned · 0 schema or parse warnings");
  });

  it("flags malformed JSON, oversized lines, and unreadable files with tool-scoped warnings", () => {
    const agHealth = simulateScanLines("antigravity", [
      '{"type":"PLANNER_RESPONSE","input_tokens":100,"output_tokens":20}',
      '{"type":"PLANNER_RESPONSE","input_tokens":100', // truncated JSON
      '{not valid json with "usage": 1}', // corrupt JSON
    ]);

    const claudeHealth = createFileParseHealth();
    claudeHealth.totalLines = 15;
    claudeHealth.matchedLines = 10;
    claudeHealth.oversizedLines = 1;

    const summary = summarizeParseHealth({
      filesScanned: { claude: 5, codex: 4, antigravity: 3 },
      unreadableFiles: { codex: 2 },
      fileStates: [
        { tool: "claude", health: claudeHealth },
        { tool: "antigravity", health: agHealth },
      ],
    });

    expect(summary.status).toBe("warn");
    expect(summary.unreadableFiles).toBe(2);
    expect(summary.malformedLines).toBe(2);
    expect(summary.oversizedLines).toBe(1);
    expect(summary.byTool.claude.status).toBe("warn");
    expect(summary.byTool.codex.status).toBe("warn");
    expect(summary.byTool.antigravity.status).toBe("warn");

    expect(summary.warnings).toEqual([
      "Claude Code: 1 oversized JSONL line skipped",
      "Codex: 2 unreadable log files skipped",
      "Antigravity: 2 malformed JSON lines skipped",
    ]);

    expect(formatParseHealthLine(summary)).toBe("WARN · 2 unreadable files, 2 malformed lines, 1 oversized line");
    expect(formatParseHealthLine(summary, "antigravity")).toBe("WARN · 2 malformed lines");
    expect(formatParseHealthLine(summary, "codex")).toBe("WARN · 2 unreadable files");
    expect(formatParseHealthLine(summary, "claude")).toBe("WARN · 1 oversized line");
  });

  it("detects vendor schema drift when usage/token fields are renamed, nested unexpectedly, or under a new record type", () => {
    // Claude Code drift: `usage` renamed to `token_metrics`, plus `input_tokens` renamed to `prompt_tokens` under `usage`
    const claudeDrift = simulateScanLines("claude", [
      JSON.stringify({
        type: "assistant",
        message: { id: "m1", model: "claude-sonnet-5-6", token_metrics: { input_tokens: 400, output_tokens: 90 } },
      }),
      JSON.stringify({
        type: "assistant",
        message: { id: "m2", model: "claude-sonnet-5-6", usage: { prompt_tokens: 500, completion_tokens: 110 } },
      }),
      JSON.stringify({
        type: "assistant",
        message: { id: "m3", model: "claude-sonnet-5-6", usage: { input_tokens: 600, output_tokens: 120 } },
      }),
    ]);

    // Codex drift: vendor introduces new `turn_usage_v2` record type with token fields
    const codexDrift = simulateScanLines("codex", [
      JSON.stringify({
        type: "turn_usage_v2",
        payload: { token_totals: { input_tokens: 1000, output_tokens: 250 } },
      }),
    ]);

    // Antigravity drift: PLANNER_RESPONSE nests token counts under `metrics` instead of top-level keys
    const agDrift = simulateScanLines("antigravity", [
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        metrics: { prompt: 700, candidates: 150 },
      }),
    ]);

    expect(claudeDrift.droppedUsageLines).toBe(2);
    expect(codexDrift.droppedUsageLines).toBe(1);
    expect(codexDrift.unknownTypes.get("turn_usage_v2")).toBe(1);
    expect(agDrift.droppedUsageLines).toBe(1);

    const summary = summarizeParseHealth({
      filesScanned: { claude: 3, codex: 2, antigravity: 1 },
      fileStates: [
        { tool: "claude", health: claudeDrift },
        { tool: "codex", health: codexDrift },
        { tool: "antigravity", health: agDrift },
      ],
    });

    expect(summary.status).toBe("warn");
    expect(summary.droppedUsageLines).toBe(4);
    expect(summary.byTool.codex.unknownTypes).toEqual([{ type: "turn_usage_v2", count: 1 }]);
    expect(summary.warnings).toContain(
      "Claude Code: 2 lines with token fields could not be parsed (possible log schema change)",
    );
    expect(summary.warnings).toContain(
      "Codex: 1 line with token fields could not be parsed (possible log schema change)",
    );
    expect(summary.warnings).toContain(
      "Codex: unrecognized record type turn_usage_v2 (1) (possible log schema change)",
    );
    expect(summary.warnings).toContain(
      "Antigravity: 1 line with token fields could not be parsed (possible log schema change)",
    );
  });

  it("keeps rare unknown record types (< 5) informational when no usage lines drop, and warns at >= 5 occurrences", () => {
    const lowUnknown = createFileParseHealth();
    lowUnknown.totalLines = 20;
    lowUnknown.matchedLines = 4;
    for (let i = 0; i < UNKNOWN_TYPE_WARN_THRESHOLD - 1; i++) {
      recordUnknownType(lowUnknown, "telemetry_heartbeat");
    }

    const infoSummary = summarizeParseHealth({
      filesScanned: { claude: 2 },
      fileStates: [{ tool: "claude", health: lowUnknown }],
    });

    expect(infoSummary.status).toBe("ok");
    expect(infoSummary.warnings).toEqual([]);
    expect(infoSummary.byTool.claude.unknownTypes).toEqual([
      { type: "telemetry_heartbeat", count: UNKNOWN_TYPE_WARN_THRESHOLD - 1 },
    ]);
    expect(formatParseHealthLine(infoSummary)).toBe("OK · 2 log files scanned · 0 schema or parse warnings");

    // Reaching UNKNOWN_TYPE_WARN_THRESHOLD (5) escalates to warn even with droppedUsageLines === 0
    recordUnknownType(lowUnknown, "telemetry_heartbeat");
    const warnSummary = summarizeParseHealth({
      filesScanned: { claude: 2 },
      fileStates: [{ tool: "claude", health: lowUnknown }],
    });

    expect(warnSummary.status).toBe("warn");
    expect(warnSummary.byTool.claude.status).toBe("warn");
    expect(warnSummary.warnings).toEqual([
      `Claude Code: unrecognized record type telemetry_heartbeat (${UNKNOWN_TYPE_WARN_THRESHOLD}) (possible log schema change)`,
    ]);
    expect(formatParseHealthLine(warnSummary)).toBe("WARN · 1 unknown record type (telemetry_heartbeat)");
  });

  it("caps reported unknownTypes per tool at MAX_REPORTED_UNKNOWN_TYPES (8) sorted by count desc then name asc", () => {
    const fileA = createFileParseHealth();
    const fileB = createFileParseHealth();
    for (let i = 0; i < 12; i++) {
      const name = `custom_type_${String(i).padStart(2, "0")}`;
      for (let c = 0; c <= i; c++) {
        recordUnknownType(i % 2 === 0 ? fileA : fileB, name);
      }
    }

    const summary = summarizeParseHealth({
      filesScanned: { codex: 2 },
      fileStates: [
        { tool: "codex", health: fileA },
        { tool: "codex", health: fileB },
      ],
    });

    expect(summary.byTool.codex.unknownTypes).toHaveLength(MAX_REPORTED_UNKNOWN_TYPES);
    expect(summary.byTool.codex.unknownTypes[0]).toEqual({ type: "custom_type_11", count: 12 });
    expect(summary.byTool.codex.unknownTypes[7]).toEqual({ type: "custom_type_04", count: 5 });
  });

  it("aggregates unpriced models across tools and scopes formatParseHealthLine with agentFilter", () => {
    const claudeHealth = createFileParseHealth();
    claudeHealth.totalLines = 50;
    claudeHealth.matchedLines = 15;
    claudeHealth.droppedUsageLines = 2;

    const agClean = createFileParseHealth();
    agClean.totalLines = 30;
    agClean.matchedLines = 10;

    const summary = summarizeParseHealth({
      filesScanned: { claude: 8, codex: 5, antigravity: 6 },
      fileStates: [
        { tool: "claude", health: claudeHealth },
        { tool: "antigravity", health: agClean },
      ],
      unpricedByTool: {
        codex: {
          events: 12,
          models: ["gpt-6.1-preview", "gpt-6.1-preview"],
        },
      },
    });

    expect(summary.status).toBe("warn");
    expect(summary.unpricedModels).toEqual(["gpt-6.1-preview"]);
    expect(summary.byTool.codex.unpricedEvents).toBe(12);
    expect(summary.byTool.codex.unpricedModels).toEqual(["gpt-6.1-preview"]);
    expect(summary.byTool.antigravity.status).toBe("ok");

    expect(summary.warnings).toEqual([
      "Claude Code: 2 lines with token fields could not be parsed (possible log schema change)",
      "Codex: 12 responses used unpriced model gpt-6.1-preview ($0 API value)",
    ]);

    // Global 1-line summary combines dropped token lines + unpriced model
    expect(formatParseHealthLine(summary)).toBe(
      "WARN · 2 dropped token lines, 1 unpriced model (gpt-6.1-preview)",
    );

    // Scoped per-agent 1-line summaries isolate each tool's own status and counts
    expect(formatParseHealthLine(summary, "claude")).toBe("WARN · 2 dropped token lines");
    expect(formatParseHealthLine(summary, "codex")).toBe("WARN · 1 unpriced model (gpt-6.1-preview)");
    expect(formatParseHealthLine(summary, "antigravity")).toBe(
      "OK · 6 log files scanned · 0 schema or parse warnings",
    );
  });

  it("supports multi-model unpriced formatting, tools subset filtering, and strips control characters from display output", () => {
    const codexDirty = createFileParseHealth();
    codexDirty.malformedLines = 9;

    const summary = summarizeParseHealth({
      tools: ["claude", "antigravity"],
      filesScanned: { claude: 4, codex: 10, antigravity: 3 },
      fileStates: [{ tool: "codex", health: codexDirty }],
      unpricedByTool: {
        claude: {
          events: 3,
          models: ["claude-next-2\n\x1b[31mbeta", "claude-next-1"],
        },
        codex: {
          events: 7,
          models: ["codex-ignored"],
        },
      },
    });

    // Codex was excluded by `tools: ["claude", "antigravity"]`
    expect(summary.filesScanned).toBe(7);
    expect(summary.malformedLines).toBe(0);
    expect(summary.byTool.codex.status).toBe("ok");
    expect(summary.unpricedModels).toHaveLength(2);

    const line = formatParseHealthLine(summary);
    expect(line).not.toContain("\n");
    expect(line).not.toContain("\x1b");
    expect(line).toBe("WARN · 2 unpriced models (claude-next-1, claude-next-2 [31mbeta)");
    expect(summary.warnings[0]).not.toContain("\n");
    expect(summary.warnings[0]).not.toContain("\x1b");
  });
});

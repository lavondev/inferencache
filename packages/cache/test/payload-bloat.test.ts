import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  analyzePayloadBloat,
  JUMBO_PAYLOAD_BYTES,
  measureClaudeToolResult,
  measureClaudeToolResultBytes,
  parseAntigravityGenericPayload,
  type PayloadRecords,
} from "../src/diagnostics/payload-bloat.ts";
import { formatUsage, summarizeUsage, UsageReader, type LogSources, type UsageEvent } from "../src/usage.ts";

const MIN = 60_000;
const NOW = new Date();
NOW.setHours(12, 0, 0, 0);
const at = (msBefore: number): string => new Date(NOW.getTime() - msBefore).toISOString();

let root: string;
const roots: string[] = [];

async function freshRoot(): Promise<LogSources> {
  root = await mkdtemp(join(tmpdir(), "inferencache-bloat-"));
  roots.push(root);
  await mkdir(join(root, "claude", "projects", "-proj"), { recursive: true });
  await mkdir(join(root, "codex", "sessions"), { recursive: true });
  await mkdir(join(root, "antigravity", "brain"), { recursive: true });
  return {
    claude: [join(root, "claude", "projects")],
    codex: [join(root, "codex", "sessions")],
    antigravity: [join(root, "antigravity", "brain")],
    claudeConfig: [],
  };
}

beforeEach(async () => {
  await freshRoot();
});

afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

const lines = (...l: string[]): string => l.map((x) => `${x}\n`).join("");

const claudeAssistant = (opts: {
  id: string;
  ts: string;
  session?: string;
  cwd?: string;
  input?: number;
  cacheRead?: number;
  output?: number;
  toolUses?: { id: string; name: string; input: Record<string, unknown> }[];
}): string =>
  JSON.stringify({
    type: "assistant",
    timestamp: opts.ts,
    sessionId: opts.session ?? "sess-c1",
    cwd: opts.cwd ?? "/home/me/proj",
    requestId: `req_${opts.id}`,
    message: {
      id: opts.id,
      model: "claude-opus-5-5",
      role: "assistant",
      content: (opts.toolUses ?? []).map((t) => ({ type: "tool_use", id: t.id, name: t.name, input: t.input })),
      usage: {
        input_tokens: opts.input ?? 1_000,
        output_tokens: opts.output ?? 200,
        cache_read_input_tokens: opts.cacheRead ?? 0,
        cache_creation_input_tokens: 0,
      },
    },
  });

const claudeToolResult = (opts: {
  ts: string;
  session?: string;
  cwd?: string;
  uuid?: string;
  results: { toolUseId: string; content: unknown; isError?: boolean }[];
}): string =>
  JSON.stringify({
    type: "user",
    timestamp: opts.ts,
    sessionId: opts.session ?? "sess-c1",
    cwd: opts.cwd ?? "/home/me/proj",
    uuid: opts.uuid ?? `u_${opts.ts}`,
    message: {
      role: "user",
      content: opts.results.map((r) => ({
        type: "tool_result",
        tool_use_id: r.toolUseId,
        content: r.content,
        ...(r.isError ? { is_error: true } : {}),
      })),
    },
  });

const agPlanner = (
  step: number,
  ts: string,
  opts: { input?: number; cacheRead?: number; output?: number; tools?: { name: string; args?: Record<string, unknown> }[] } = {},
): string =>
  JSON.stringify({
    step_index: step,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: ts,
    model: "gemini-4-neon-high",
    input_tokens: opts.input ?? 2_000,
    cache_read_tokens: opts.cacheRead ?? 0,
    output_tokens: opts.output ?? 300,
    ...(opts.tools ? { tool_calls: opts.tools.map((t) => ({ name: t.name, args: t.args ?? {} })) } : {}),
  });

const agGeneric = (
  step: number,
  ts: string,
  content: string,
  opts: { source?: string; media?: { mime_type: string; uri: string }[] } = {},
): string =>
  JSON.stringify({
    step_index: step,
    source: opts.source ?? "MODEL",
    type: "GENERIC",
    status: "DONE",
    created_at: ts,
    content,
    ...(opts.media ? { media: opts.media } : {}),
  });

const ev = (
  tool: "claude" | "antigravity",
  msBefore: number,
  usage: { input: number; cacheRead: number; output?: number },
  extra: Partial<UsageEvent> = {},
): UsageEvent => ({
  tool,
  ts: NOW.getTime() - msBefore,
  model: tool === "claude" ? "claude-opus-5-5" : "gemini-4-neon-high",
  usage: { input: usage.input, cacheRead: usage.cacheRead, output: usage.output ?? 200, cacheWrite5m: 0, cacheWrite1h: 0 },
  valueUsd: 0.1,
  session: "s1",
  project: "/home/me/proj",
  ...extra,
});

describe("payload-bloat byte helpers", () => {
  it("measures Claude string and text-block bytes and counts image blocks without measuring base64", () => {
    expect(measureClaudeToolResultBytes("hello")).toBe(5);
    expect(measureClaudeToolResultBytes([{ type: "text", text: "héllo" }])).toBe(6);
    expect(
      measureClaudeToolResult([
        { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(300_000) } },
      ]),
    ).toEqual({ bytes: 0, mediaCount: 1 });
    expect(
      measureClaudeToolResult([
        { type: "text", text: "header" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(20_000) } },
      ]),
    ).toEqual({ bytes: 6, mediaCount: 1 });
    expect(
      measureClaudeToolResultBytes([
        { type: "text", text: "header" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(20_000) } },
      ]),
    ).toBe(6);
    expect(measureClaudeToolResultBytes(null)).toBe(0);
  });

  it("parses Antigravity GENERIC content bytes + <truncated N bytes> + media[] attachments", () => {
    const res = parseAntigravityGenericPayload({
      content: "preview <truncated 40,000 bytes>",
      media: [
        { mime_type: "image/png", uri: "file:///tmp/a.png" },
        { mime_type: "image/webp", uri: "file:///tmp/b.webp" },
        { mime_type: "audio/wav", uri: "file:///tmp/c.wav" },
      ],
    });
    expect(res.truncated).toBe(true);
    expect(res.truncatedBytes).toBe(40_000);
    expect(res.bytes).toBe(Buffer.byteLength("preview <truncated 40,000 bytes>", "utf8") + 40_000);
    expect(res.mediaCount).toBe(2);
  });
});

describe("Claude Code payload bloat & file-read tracking", () => {
  it("measures jumbo outputs (>=16 KB), tracks whole-file reads, clears seen on Edit/Write/MultiEdit, and deduplicates resumed logs", async () => {
    const file = join(root, "claude", "projects", "-proj", "sess-c1.jsonl");
    const resumed = join(root, "claude", "projects", "-proj", "sess-c1-resumed.jsonl");
    const secretText = "SENSITIVE_SECRET_TEXT_MUST_NOT_LEAK_" + "x".repeat(24_000);

    const initialLines = [
      // Turn 1: Read whole screenshot.png + Read ranged code.ts
      claudeAssistant({
        id: "m1",
        ts: at(50 * MIN),
        input: 5_000,
        cacheRead: 0,
        toolUses: [
          { id: "tu_img_1", name: "Read", input: { file_path: "/home/me/proj/ui/shot.png" } },
          { id: "tu_code_1", name: "Read", input: { file_path: "/home/me/proj/src/app.ts", offset: 0, limit: 50 } },
        ],
      }),
      claudeToolResult({
        ts: at(49 * MIN),
        results: [
          { toolUseId: "tu_img_1", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "B".repeat(24_000) } }] },
          { toolUseId: "tu_code_1", content: "a".repeat(15_999) }, // 1 byte below 16 KB threshold!
        ],
      }),
      // Turn 2: Re-read unchanged shot.png (repeat #1) + Read different range of app.ts (NOT repeat!) + jumbo Bash
      claudeAssistant({
        id: "m2",
        ts: at(40 * MIN),
        input: 10_000,
        cacheRead: 12_000,
        toolUses: [
          { id: "tu_img_2", name: "Read", input: { file_path: "/home/me/proj/ui/shot.png" } },
          { id: "tu_code_2", name: "Read", input: { file_path: "/home/me/proj/src/app.ts", offset: 50, limit: 50 } },
          { id: "tu_bash_1", name: "Bash", input: { command: "npm test" } },
        ],
      }),
      claudeToolResult({
        ts: at(39 * MIN),
        results: [
          { toolUseId: "tu_img_2", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "B".repeat(24_000) } }] },
          { toolUseId: "tu_code_2", content: "const y = 2;" },
          { toolUseId: "tu_bash_1", content: secretText },
        ],
      }),
      // Turn 3: Re-read shot.png again (repeat #2) + Edit app.ts (clears app.ts from seen)
      claudeAssistant({
        id: "m3",
        ts: at(30 * MIN),
        input: 8_000,
        cacheRead: 25_000,
        toolUses: [
          { id: "tu_img_3", name: "Read", input: { file_path: "/home/me/proj/ui/shot.png" } },
          { id: "tu_edit_1", name: "Edit", input: { file_path: "/home/me/proj/src/app.ts" } },
        ],
      }),
      claudeToolResult({
        ts: at(29 * MIN),
        results: [
          { toolUseId: "tu_img_3", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "B".repeat(24_000) } }] },
          { toolUseId: "tu_edit_1", content: "ok" },
        ],
      }),
    ];

    await writeFile(file, lines(...initialLines));
    // Resumed file duplicates earlier lines and adds Turn 4 (reads app.ts 0..50 after Edit -> NOT repeat!)
    await writeFile(
      resumed,
      lines(
        ...initialLines,
        claudeAssistant({
          id: "m4",
          ts: at(20 * MIN),
          input: 1_000,
          cacheRead: 35_000,
          toolUses: [{ id: "tu_code_3", name: "Read", input: { file_path: "/home/me/proj/src/app.ts", offset: 0, limit: 50 } }],
        }),
      ),
    );

    const reader = new UsageReader({
      claude: [join(root, "claude", "projects")],
      codex: [join(root, "codex", "sessions")],
      antigravity: [join(root, "antigravity", "brain")],
      claudeConfig: [],
    });

    const log1 = await reader.read(NOW.getTime());
    // Incrementally append tool_result for m4 and a final Turn 5 reading cache
    await appendFile(
      resumed,
      lines(
        claudeToolResult({ ts: at(19 * MIN), results: [{ toolUseId: "tu_code_3", content: "edited content" }] }),
        claudeAssistant({ id: "m5", ts: at(10 * MIN), input: 500, cacheRead: 40_000 }),
      ),
    );

    const log2 = await reader.read(NOW.getTime());
    expect(log1.events.length).toBe(4);
    expect(log2.events.length).toBe(5);

    // Ensure no raw prompt/output text is ever persisted on UsageLog or UsageData
    expect(JSON.stringify(log2)).not.toContain("SENSITIVE_SECRET_TEXT");

    const data = summarizeUsage(log2, { now: NOW, range: "24h", home: "/home/me" });
    expect(JSON.stringify(data)).not.toContain("SENSITIVE_SECRET_TEXT");

    const pb = data.insights.payloadBloat;
    expect(pb.jumboThresholdBytes).toBe(JUMBO_PAYLOAD_BYTES);

    const readTool = pb.byTool.find((t) => t.tool === "claude" && t.toolName === "Read")!;
    expect(readTool).toMatchObject({
      calls: 6, // 3 shot.png + 3 app.ts (deduplicated across resumed copy!)
      jumboCount: 0, // base64 image blocks are counted as media, not measured as oversized text
      jumboBytes: 0,
      totalBytes: 15_999 + Buffer.byteLength("const y = 2;") + Buffer.byteLength("edited content"),
    });
    expect(pb.mediaAttachments).toBe(3);

    const bashTool = pb.byTool.find((t) => t.tool === "claude" && t.toolName === "Bash")!;
    expect(bashTool).toMatchObject({
      calls: 1,
      jumboCount: 1,
      jumboBytes: Buffer.byteLength(secretText),
    });

    // File reads: 3 shot.png (media, whole-file, 2 repeats) + 3 app.ts (code, ranged, 0 repeats because Edit cleared seen!)
    expect(pb.fileReads.total).toBe(6);
    expect(pb.fileReads.wholeFile).toBe(3);
    expect(pb.fileReads.wholeFileShare).toBeCloseTo(0.5, 6);
    expect(pb.fileReads.repeated).toBe(2);
    expect(pb.fileReads.media).toMatchObject({ total: 3, wholeFile: 3, wholeFileShare: 1, repeated: 2, bytes: 0 });
    expect(pb.fileReads.code).toMatchObject({ total: 3, wholeFile: 0, wholeFileShare: 0, repeated: 0 });
    expect(pb.fileReads.topRepeated).toHaveLength(1);
    expect(pb.fileReads.topRepeated[0]).toMatchObject({
      tool: "claude",
      path: "~/proj/ui/shot.png",
      isMedia: true,
      totalReads: 3,
      repeatCount: 2,
      wholeFileReads: 3,
      totalBytes: 0,
      sessions: 1,
    });

    // Bounded amplification invariant: total amplified tokens <= sum of session cacheRead
    const totalCacheRead = log2.events.reduce((s, e) => s + e.usage.cacheRead, 0);
    expect(pb.amplifiedTokens).toBeGreaterThan(0);
    expect(pb.amplifiedTokens).toBeLessThanOrEqual(totalCacheRead);

    // Actionable lever finding & CLI summary
    const finding = data.insights.findings.find((f) => f.id === "claude-payload-bloat");
    expect(finding).toBeDefined();
    expect(finding!.kind).toBe("lever");
    expect(finding!.title).toContain("Bash");
    expect(finding!.title).toContain("repeated media reads");
    expect(finding!.evidence.some((e) => e.value.includes("shot.png"))).toBe(true);

    const text = formatUsage(data);
    expect(text).toContain("Payload & media bloat");
    expect(text).toContain("shot.png");
    expect(text).toContain("2 repeats · media");
  });
});

describe("Antigravity GENERIC payloads, <truncated N bytes>, media[], and read_file tracking", () => {
  it("tracks truncated outputs, media attachments, whole-file vs ranged read_file, and edit_file cache clearing", async () => {
    const dir = join(root, "antigravity", "brain", "conv-ag-1", ".system_generated", "logs");
    await mkdir(dir, { recursive: true });
    const file = join(dir, "transcript.jsonl");

    const transcript = lines(
      // Step 0: user input (must NOT count as tool output, even though it's GENERIC)
      agGeneric(0, at(60 * MIN), "Please check the UI screenshot", { source: "USER" }),
      // Step 1: PLANNER_RESPONSE calls read_file (whole .png) and read_file (ranged .ts)
      agPlanner(1, at(50 * MIN), {
        input: 5_000,
        cacheRead: 0,
        tools: [
          { name: "read_file", args: { Path: '"/home/me/proj/mock.png"' } },
          { name: "read_file", args: { Path: '"/home/me/proj/index.ts"', StartLine: '"1"', EndLine: '"40"' } },
        ],
      }),
      // Step 2: GENERIC for mock.png (truncated + media)
      agGeneric(2, at(49 * MIN), "Loaded image <truncated 30000 bytes>", {
        media: [{ mime_type: "image/png", uri: "file:///home/me/proj/mock.png" }],
      }),
      // Step 3: GENERIC for index.ts
      agGeneric(3, at(48 * MIN), "export const x = 1;"),
      // Step 4: PLANNER_RESPONSE re-reads mock.png (repeat #1) and runs run_command
      agPlanner(4, at(40 * MIN), {
        input: 2_000,
        cacheRead: 15_000,
        tools: [
          { name: "read_file", args: { Path: '"/home/me/proj/mock.png"' } },
          { name: "run_command", args: { CommandLine: '"npm test"' } },
        ],
      }),
      // Step 5: GENERIC for mock.png repeat
      agGeneric(5, at(39 * MIN), "Loaded image <truncated 30000 bytes>", {
        media: [{ mime_type: "image/png", uri: "file:///home/me/proj/mock.png" }],
      }),
      // Step 6: GENERIC for run_command (large output with truncation)
      agGeneric(6, at(38 * MIN), "test output... <truncated 20000 bytes>"),
      // Step 7: PLANNER_RESPONSE calls edit_file on mock.png? Or index.ts, plus re-reads index.ts 1..40 BEFORE edit (repeat #1) then edits
      agPlanner(7, at(30 * MIN), {
        input: 1_500,
        cacheRead: 30_000,
        tools: [
          { name: "read_file", args: { Path: '"/home/me/proj/index.ts"', StartLine: "1", EndLine: "40" } },
          { name: "edit_file", args: { Path: '"/home/me/proj/index.ts"' } },
        ],
      }),
      agGeneric(8, at(29 * MIN), "export const x = 1;"),
      agGeneric(9, at(28 * MIN), "edited"),
      // Step 10: PLANNER_RESPONSE re-reads index.ts 1..40 AFTER edit (NOT a repeat!)
      agPlanner(10, at(20 * MIN), {
        input: 1_000,
        cacheRead: 35_000,
        tools: [{ name: "read_file", args: { Path: '"/home/me/proj/index.ts"', StartLine: "1", EndLine: "40" } }],
      }),
      agGeneric(11, at(19 * MIN), "export const x = 2;"),
    );

    await writeFile(file, transcript);

    const log = await new UsageReader({
      claude: [join(root, "claude", "projects")],
      codex: [join(root, "codex", "sessions")],
      antigravity: [join(root, "antigravity", "brain")],
      claudeConfig: [],
    }).read(NOW.getTime());

    const data = summarizeUsage(log, { now: NOW, range: "24h", home: "/home/me" });
    const pb = data.insights.payloadBloat;

    expect(pb.mediaAttachments).toBe(2);
    expect(pb.truncatedOutputs).toBe(3);
    expect(pb.truncatedBytes).toBe(80_000);
    expect(pb.totalCalls).toBe(7); // 2 + 2 + 2 + 1 (USER GENERIC at step 0 excluded!)
    expect(pb.jumboCount).toBe(3); // 2 mock.png (~30k each) + 1 run_command (~20k)

    expect(pb.fileReads.total).toBe(5);
    expect(pb.fileReads.wholeFile).toBe(2); // 2 mock.png whole reads; 3 index.ts ranged reads
    expect(pb.fileReads.wholeFileShare).toBeCloseTo(0.4, 6);
    expect(pb.fileReads.repeated).toBe(2); // 1 mock.png repeat + 1 pre-edit index.ts repeat
    expect(pb.fileReads.media).toMatchObject({ total: 2, wholeFile: 2, repeated: 1 });
    expect(pb.fileReads.code).toMatchObject({ total: 3, wholeFile: 0, repeated: 1 });
    expect(pb.fileReads.topRepeated[0]).toMatchObject({
      tool: "antigravity",
      path: "~/proj/mock.png",
      isMedia: true,
      repeatCount: 1,
    });

    const finding = data.insights.findings.find((f) => f.id === "antigravity-payload-bloat");
    expect(finding).toBeDefined();
    expect(finding!.kind).toBe("lever");
    expect(formatUsage(data)).toContain("2 media images · 3 truncated outputs");
  });
});

describe("bounded downstream re-read amplification", () => {
  const short = (p: string): string => p;

  it("computes Math.round(bytes / 4) * remainingTurns before compaction, and stops at compaction", () => {
    const events: UsageEvent[] = [
      // Turn 0 (ts -50m): context 10k, invokes jumbo Read (32,000 bytes = 8,000 tokens)
      ev("claude", 50 * MIN, { input: 10_000, cacheRead: 0 }, { turnKey: "t0" }),
      // Turn 1 (ts -40m): context 20k (warm cacheRead 18k)
      ev("claude", 40 * MIN, { input: 2_000, cacheRead: 18_000 }, { turnKey: "t1" }),
      // Turn 2 (ts -30m): context 22k (warm cacheRead 20k)
      ev("claude", 30 * MIN, { input: 2_000, cacheRead: 20_000 }, { turnKey: "t2" }),
      // Turn 3 (ts -20m): COMPACTION! Context drops from 22k -> 3k (< 0.6 * 22k)
      ev("claude", 20 * MIN, { input: 3_000, cacheRead: 0 }, { turnKey: "t3" }),
      // Turn 4 (ts -10m): post-compaction turn with 50k cacheRead (must NOT be attributed to pre-compaction jumbo!)
      ev("claude", 10 * MIN, { input: 1_000, cacheRead: 50_000 }, { turnKey: "t4" }),
    ];
    const payloads: PayloadRecords = {
      outputs: [
        {
          tool: "claude",
          session: "s1",
          project: "/home/me/proj",
          ts: NOW.getTime() - 49 * MIN,
          turnKey: "t0",
          toolName: "Read",
          bytes: 32_000,
          filePath: "/home/me/proj/big.png",
        },
      ],
      fileAccesses: [],
    };
    const res = analyzePayloadBloat(events, payloads, short);
    // Remaining turns before Turn 3 compaction = 2 (Turn 1 & Turn 2).
    // 8,000 * 2 = 16,000 <= (18,000 + 20,000 = 38,000).
    expect(res.amplifiedTokens).toBe(16_000);
    expect(res.topPayloads[0]).toMatchObject({
      estimatedTokens: 8_000,
      remainingTurns: 2,
      amplifiedTokens: 16_000,
    });
  });

  it("caps amplification against actual subsequent cacheRead tokens on cold or multi-jumbo sessions", () => {
    // Case 1: Cold session (0 cacheRead on subsequent turns) -> amplification MUST be 0
    const coldEvents: UsageEvent[] = [
      ev("claude", 30 * MIN, { input: 10_000, cacheRead: 0 }, { session: "cold", turnKey: "c0" }),
      ev("claude", 20 * MIN, { input: 20_000, cacheRead: 0 }, { session: "cold", turnKey: "c1" }),
      ev("claude", 10 * MIN, { input: 25_000, cacheRead: 0 }, { session: "cold", turnKey: "c2" }),
    ];
    const coldPayloads: PayloadRecords = {
      outputs: [{ tool: "claude", session: "cold", project: "/p", ts: NOW.getTime() - 29 * MIN, turnKey: "c0", toolName: "Bash", bytes: 40_000 }],
      fileAccesses: [],
    };
    expect(analyzePayloadBloat(coldEvents, coldPayloads, short).amplifiedTokens).toBe(0);

    // Case 2: Multi-jumbo session where raw sum would vastly exceed total session cacheRead
    const hotEvents: UsageEvent[] = [
      ev("claude", 50 * MIN, { input: 10_000, cacheRead: 0 }, { session: "multi", turnKey: "m0" }),
      ev("claude", 40 * MIN, { input: 5_000, cacheRead: 40_000 }, { session: "multi", turnKey: "m1" }),
      ev("claude", 30 * MIN, { input: 5_000, cacheRead: 40_000 }, { session: "multi", turnKey: "m2" }),
      ev("claude", 20 * MIN, { input: 5_000, cacheRead: 40_000 }, { session: "multi", turnKey: "m3" }),
    ];
    // Total session cacheRead = 120,000. Two 200 KB (50k token) payloads would raw-sum to 50k*3 + 50k*2 = 250k > 120k.
    const hotPayloads: PayloadRecords = {
      outputs: [
        { tool: "claude", session: "multi", project: "/p", ts: NOW.getTime() - 49 * MIN, turnKey: "m0", toolName: "browser_batch", bytes: 200_000 },
        { tool: "claude", session: "multi", project: "/p", ts: NOW.getTime() - 39 * MIN, turnKey: "m1", toolName: "Read", bytes: 200_000 },
      ],
      fileAccesses: [],
    };
    const res = analyzePayloadBloat(hotEvents, hotPayloads, short);
    expect(res.amplifiedTokens).toBeLessThanOrEqual(120_000);
    expect(res.amplifiedTokens).toBe(120_000);
    expect(res.topPayloads).toHaveLength(2);
    const sumSamples = res.topPayloads.reduce((a, p) => a + p.amplifiedTokens, 0);
    expect(sumSamples).toBe(res.amplifiedTokens);
  });

  it("caps topPayloads at 5 ranked by amplifiedTokens descending", () => {
    const events: UsageEvent[] = [
      ev("claude", 90 * MIN, { input: 10_000, cacheRead: 0 }, { turnKey: "t0" }),
      ...Array.from({ length: 8 }, (_, idx) =>
        ev("claude", (80 - idx * 10) * MIN, { input: 1_000, cacheRead: 500_000 }, { turnKey: `t${idx + 1}` }),
      ),
    ];
    const outputs = Array.from({ length: 7 }, (_, idx) => ({
      tool: "claude" as const,
      session: "s1",
      project: "/p",
      ts: NOW.getTime() - (89 - idx * 10) * MIN,
      turnKey: `t${idx}`,
      toolName: `Tool${idx}`,
      bytes: 20_000 + idx * 4_000,
    }));
    const res = analyzePayloadBloat(events, { outputs, fileAccesses: [] }, short);
    expect(res.topPayloads).toHaveLength(5);
    for (let i = 1; i < res.topPayloads.length; i++) {
      expect(res.topPayloads[i - 1]!.amplifiedTokens).toBeGreaterThanOrEqual(res.topPayloads[i]!.amplifiedTokens);
    }
  });

  it("separates all media extensions, clears seen on Write/MultiEdit/write_file, isolates sessions, and suppresses noisy findings on small sessions", async () => {
    const claudeS1 = join(root, "claude", "projects", "-proj", "small-s1.jsonl");
    const claudeS2 = join(root, "claude", "projects", "-proj", "small-s2.jsonl");
    await writeFile(
      claudeS1,
      lines(
        claudeAssistant({
          id: "s1m1",
          session: "s1",
          ts: at(50 * MIN),
          toolUses: [
            { id: "u1", name: "Read", input: { file_path: "/home/me/proj/a.JPG" } },
            { id: "u2", name: "Read", input: { file_path: "/home/me/proj/b.webp" } },
            { id: "u3", name: "Read", input: { file_path: "/home/me/proj/doc.pdf", pages: "1-2" } },
            { id: "u4", name: "Write", input: { file_path: "/home/me/proj/a.JPG" } },
            { id: "u5", name: "Read", input: { file_path: "/home/me/proj/a.JPG" } },
            { id: "u6", name: "MultiEdit", input: { file_path: "/home/me/proj/b.webp" } },
            { id: "u7", name: "Read", input: { file_path: "/home/me/proj/b.webp" } },
          ],
        }),
        claudeToolResult({
          session: "s1",
          ts: at(49 * MIN),
          results: [
            { toolUseId: "u1", content: "small" },
            { toolUseId: "u2", content: "small" },
            { toolUseId: "u3", content: "small" },
            { toolUseId: "u4", content: "ok" },
            { toolUseId: "u5", content: "small" },
            { toolUseId: "u6", content: "ok" },
            { toolUseId: "u7", content: "small" },
          ],
        }),
      ),
    );
    // Separate session reads the exact same file once: must NOT count as an intra-session repeat
    await writeFile(
      claudeS2,
      lines(
        claudeAssistant({
          id: "s2m1",
          session: "s2",
          ts: at(40 * MIN),
          toolUses: [{ id: "u8", name: "Read", input: { file_path: "/home/me/proj/a.JPG" } }],
        }),
        claudeToolResult({ session: "s2", ts: at(39 * MIN), results: [{ toolUseId: "u8", content: "small" }] }),
      ),
    );

    const log = await new UsageReader({
      claude: [join(root, "claude", "projects")],
      codex: [join(root, "codex", "sessions")],
      antigravity: [join(root, "antigravity", "brain")],
      claudeConfig: [],
    }).read(NOW.getTime());

    const data = summarizeUsage(log, { now: NOW, range: "24h", home: "/home/me" });
    const pb = data.insights.payloadBloat;
    expect(pb.jumboCount).toBe(0);
    expect(pb.fileReads.total).toBe(6);
    expect(pb.fileReads.media.total).toBe(6);
    expect(pb.fileReads.wholeFile).toBe(5); // doc.pdf had pages: "1-2"
    expect(pb.fileReads.repeated).toBe(0); // Write + MultiEdit cleared seen; s2 is separate session
    expect(data.insights.findings.some((f) => f.id === "claude-payload-bloat")).toBe(false);
  });
});

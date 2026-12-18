import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalJson, exactKey, normalizeText, tenantOf } from "../src/keys.ts";
import { parseRequest, parseResponse, parseSse } from "../src/parse.ts";
import { costUsd, findModel } from "../src/pricing.ts";
import { buildReport, classify, formatReport } from "../src/report.ts";
import { dashboardData, parseRange, rangeStart } from "../src/dashboard-data.ts";
import { isLocalHost } from "../src/dashboard.ts";
import { Store, type RequestRow } from "../src/store.ts";

describe("keys", () => {
  it("ignores key order and delivery-only fields", () => {
    const a = exactKey("anthropic", "messages", { model: "m", messages: [{ role: "user", content: "hi" }], stream: true, metadata: { user_id: "u" } });
    const b = exactKey("anthropic", "messages", { messages: [{ content: "hi", role: "user" }], model: "m" });
    expect(a).toBe(b);
    expect(exactKey("anthropic", "messages", { model: "m", temperature: 0 })).not.toBe(exactKey("anthropic", "messages", { model: "m", temperature: 1 }));
  });

  it("sorts nested keys and bounds extreme nesting depth safely", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [{ f: 1, e: 2 }] } })).toBe('{"a":{"c":[{"e":2,"f":1}],"d":2},"b":1}');
    let nested: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 200; i++) nested = { next: nested };
    expect(() => canonicalJson(nested)).not.toThrow();
    const withProto = JSON.parse('{"__proto__":{"polluted":true},"a":1}') as Record<string, unknown>;
    expect(canonicalJson(withProto)).toContain('"__proto__":');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("normalizes case, punctuation and spacing", () => {
    expect(normalizeText("  What's   the Capital, of FRANCE?! ")).toBe("what s the capital of france");
  });

  it("hashes the credential and drops the Bearer prefix", () => {
    expect(tenantOf({ authorization: "Bearer abc" })).toBe(tenantOf({ "x-api-key": "abc" }));
    expect(tenantOf({})).toBeNull();
  });
});

describe("request parsing", () => {
  it("flags an Anthropic tool result as the last turn", () => {
    const info = parseRequest("messages", {
      model: "claude-opus-5-5",
      messages: [
        { role: "user", content: "check the weather" },
        { role: "assistant", content: [{ type: "tool_use", id: "t", name: "w", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "sunny" }] },
      ],
    });
    expect(info.hasToolResult).toBe(true);
    expect(info.userText).toBeNull();
    expect(info.turns).toBe(3);
  });

  it("separates chat system messages from the conversation", () => {
    const info = parseRequest("chat", {
      model: "gpt-5.5",
      messages: [
        { role: "developer", content: "Be brief." },
        { role: "user", content: [{ type: "text", text: "Hi" }] },
      ],
    });
    expect(info.system).toContain("Be brief.");
    expect(info.userText).toBe("Hi");
    expect(info.context).toBe("[]");
  });

  it("treats a Responses previous_response_id as context", () => {
    const a = parseRequest("responses", { model: "gpt-5.5", input: "Hi", previous_response_id: "resp_1" });
    const b = parseRequest("responses", { model: "gpt-5.5", input: "Hi" });
    expect(a.userText).toBe("Hi");
    expect(a.context).not.toBe(b.context);
    expect(parseRequest("responses", { input: [{ type: "function_call_output", call_id: "c", output: "x" }] }).hasToolResult).toBe(true);
  });
});

describe("response parsing", () => {
  const anthropic = (stop_reason: string) => JSON.stringify({ content: [{ type: "text", text: "x" }], stop_reason, usage: { input_tokens: 1, output_tokens: 1 } });

  it("maps Anthropic stop reasons", () => {
    expect(parseResponse("messages", anthropic("end_turn"), false).outcome).toBe("final");
    expect(parseResponse("messages", anthropic("stop_sequence"), false).outcome).toBe("final");
    expect(parseResponse("messages", anthropic("max_tokens"), false).outcome).toBe("max_tokens");
    expect(parseResponse("messages", anthropic("refusal"), false).outcome).toBe("refusal");
    expect(parseResponse("messages", anthropic("pause_turn"), false).outcome).toBe("pause");
  });

  it("treats a server tool block as tool use", () => {
    const body = JSON.stringify({ content: [{ type: "server_tool_use", id: "s", name: "web_search", input: {} }, { type: "text", text: "x" }], stop_reason: "end_turn", usage: {} });
    expect(parseResponse("messages", body, false).outcome).toBe("tool_use");
  });

  it("reads Anthropic cache writes split by lifetime", () => {
    const body = JSON.stringify({
      content: [{ type: "text", text: "x" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 300, cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 200 } },
    });
    expect(parseResponse("messages", body, false).usage).toEqual({ input: 10, output: 5, cacheRead: 0, cacheWrite5m: 100, cacheWrite1h: 200 });
  });

  it("maps chat finish reasons and refusals", () => {
    const chat = (message: unknown, finish_reason: string) => JSON.stringify({ choices: [{ index: 0, message, finish_reason }] });
    expect(parseResponse("chat", chat({ content: "x" }, "stop"), false).outcome).toBe("final");
    expect(parseResponse("chat", chat({ content: "x" }, "length"), false).outcome).toBe("max_tokens");
    expect(parseResponse("chat", chat({ content: null, tool_calls: [{ id: "c" }] }, "tool_calls"), false).outcome).toBe("tool_use");
    expect(parseResponse("chat", chat({ content: null, refusal: "no" }, "stop"), false).outcome).toBe("refusal");
  });

  it("treats a Responses function call as tool use and incomplete as cut off", () => {
    const responses = (output: unknown[], status: string) => JSON.stringify({ status, output, usage: { input_tokens: 1, output_tokens: 1 } });
    expect(parseResponse("responses", responses([{ type: "function_call", name: "f", arguments: "{}" }], "completed"), false).outcome).toBe("tool_use");
    expect(parseResponse("responses", responses([{ type: "message", content: [{ type: "output_text", text: "x" }] }], "incomplete"), false).outcome).toBe("max_tokens");
  });

  it("splits SSE across CRLF line endings and skips [DONE]", () => {
    expect(parseSse('event: a\r\ndata: {"x":1}\r\n\r\ndata: [DONE]\r\n\r\n')).toEqual([{ event: "a", data: { x: 1 } }]);
  });

  it("throws on a body that is not JSON, so it is logged as not_json", () => {
    expect(() => parseResponse("messages", "<html>", false)).toThrow();
  });
});

describe("pricing", () => {
  it("matches dated and suffixed model ids to the longest table id", () => {
    expect(findModel("claude-opus-5-5-20261101")?.id).toBe("claude-opus-5-5");
    expect(findModel("gpt-5.4-mini-2026-03-01")?.id).toBe("gpt-5.4-mini");
    expect(findModel("gpt-5.5-pro")?.id).toBe("gpt-5.5-pro");
    expect(findModel("claude-opus-5-5[1m]")?.id).toBe("claude-opus-5-5");
    expect(findModel("gemini-4-neon-high")?.id).toBe("gemini-4-neon");
    expect(findModel("gemini-4-carbon-high")?.id).toBe("gemini-4-carbon");
    expect(findModel("gemini-3.1-pro-preview")?.id).toBe("gemini-3.1-pro");
    expect(findModel("gemini-3.8-flash-preview")?.id).toBe("gemini-3.8-flash");
    expect(findModel("models/gemini-2.5-flash-lite")?.id).toBe("gemini-2.5-flash-lite");
    expect(findModel("some-local-model")).toBeNull();
  });

  it("prices Gemini models with implicit cache-read discounts and sane table entries", () => {
    // gemini-4-neon: $3/M input, $0.15/M cache read, $15/M output.
    const cost = costUsd("gemini-4-neon-high", { input: 100_000, output: 10_000, cacheRead: 1_000_000, cacheWrite5m: 0, cacheWrite1h: 0 }, new Date("2026-12-10"));
    expect(cost).toBeCloseTo(0.3 + 0.15 + 0.15, 10);

    const raw = JSON.parse(readFileSync(new URL("../src/gemini-prices.json", import.meta.url), "utf8")) as {
      models: { id: string; prices: { source: string; checkedOn: string; perMTok: Record<string, number> }[] }[];
    };
    expect(raw.models.length).toBeGreaterThan(5);
    for (const m of raw.models) {
      for (const p of m.prices) {
        expect(p.source.length).toBeGreaterThan(8);
        expect(p.checkedOn).toMatch(/^2026-\d{2}-\d{2}$/);
        const input = p.perMTok["input:text:none:-"]!;
        const read = p.perMTok["input:text:read:-"]!;
        const output = p.perMTok["output:text:none:-"]!;
        expect(input).toBeGreaterThan(0);
        expect(output).toBeGreaterThan(0);
        expect(read).toBeLessThan(input);
      }
    }
  });

  it("leaves unknown models unpriced", () => {
    expect(costUsd("some-local-model", { input: 1, output: 1, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 })).toBeNull();
  });
});

describe("report", () => {
  let id = 0;
  const row = (over: Partial<RequestRow>): RequestRow => ({
    ts: ++id * 1000,
    provider: "anthropic",
    endpoint: "messages",
    path: "/v1/messages",
    status: 200,
    model: "claude-opus-5-5",
    stream: 0,
    latency_ms: 2000,
    ttfb_ms: 500,
    input_tokens: 100,
    output_tokens: 100,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cost_usd: 0.01,
    stop_reason: "end_turn",
    eligible: 1,
    ineligible_reason: null,
    exact_key: `e${id}`,
    partition_key: "p",
    context_key: "c",
    norm_key: `n${id}`,
    turns: 1,
    user_text: `unique question number ${id}`,
    output_hash: `o${id}`,
    output_text: null,
    tenant: "t",
    bytes: 100,
    aborted: 0,
    capture_error: null,
    ...over,
  });

  it("counts each repeat once, at the strongest level", () => {
    const rows = [
      row({ exact_key: "A", norm_key: "N", output_hash: "X", user_text: "how do I reverse a list in python" }),
      row({ exact_key: "A", norm_key: "N", output_hash: "X", user_text: "how do I reverse a list in python" }),
      row({ exact_key: "B", norm_key: "N", user_text: "How do I reverse a list in Python?" }),
      row({ user_text: "how do I reverse a list in python quickly" }),
      row({ user_text: "how do I reverse a list in python", partition_key: "other" }),
      row({ eligible: 0, ineligible_reason: "tool_use", exact_key: "A" }),
    ];
    const r = buildReport(rows);
    expect(r.totals).toMatchObject({ requests: 6, eligible: 5 });
    expect(r.exact).toMatchObject({ hits: 1, sameAnswer: 1 });
    expect(r.normalized.hits).toBe(1);
    expect(r.nearRepeats.hits).toBe(1);
    expect(r.exact.savedUsd).toBeCloseTo(0.01);
    expect(r.ineligible).toEqual([{ reason: "tool_use", count: 1 }]);
    expect(formatReport(r)).toContain("Exact repeat");
  });

  it("does not let an ineligible request seed a hit", () => {
    const r = buildReport([row({ eligible: 0, ineligible_reason: "max_tokens", exact_key: "A" }), row({ exact_key: "A" })]);
    expect(r.exact.hits).toBe(0);
  });

  it("reports near repeats as unavailable when no text was stored", () => {
    const r = buildReport([row({ user_text: null }), row({ user_text: null })]);
    expect(r.nearRepeats.textAvailable).toBe(false);
    expect(formatReport(r)).toContain("n/a");
  });

  it("labels each request with what a cache would have done", () => {
    const rows = [
      row({ exact_key: "A", norm_key: "N", output_hash: "X", user_text: "how do I reverse a list in python" }),
      row({ exact_key: "A", norm_key: "N", output_hash: "Y", user_text: "how do I reverse a list in python" }),
      row({ exact_key: "B", norm_key: "N", user_text: "How do I reverse a list in Python?" }),
      row({ user_text: "how do I reverse a list in python quickly" }),
      row({ eligible: 0, ineligible_reason: "tool_use" }),
    ];
    const labels = classify(rows);
    expect(labels.map((c) => c.outcome)).toEqual(["miss", "exact", "normalized", "near", "ineligible"]);
    expect(labels[1]?.sameAnswer).toBe(false);
  });

  it("buckets spend and would-be savings by local hour, filling the empty hours", () => {
    const start = new Date(2026, 11, 1, 10, 0, 0).getTime();
    const r = buildReport([
      row({ ts: start, exact_key: "A" }),
      row({ ts: start + 10 * 60_000, exact_key: "A" }),
      row({ ts: start + 3 * 3_600_000 + 60_000 }),
    ]);
    expect(r.timeline.unit).toBe("hour");
    expect(r.timeline.buckets.map((b) => b.requests)).toEqual([2, 0, 0, 1]);
    expect(r.timeline.buckets[0]).toMatchObject({ start, exactHits: 1 });
    expect(r.timeline.buckets[0]?.exactUsd).toBeCloseTo(0.01);
    const spent = r.timeline.buckets.reduce((sum, b) => sum + b.costUsd, 0);
    expect(spent).toBeCloseTo(r.totals.costUsd);
  });

  it("buckets by day once the log covers more than two days", () => {
    const start = new Date(2026, 11, 1, 10, 0, 0).getTime();
    const r = buildReport([row({ ts: start }), row({ ts: start + 5 * 86_400_000 })]);
    expect(r.timeline.unit).toBe("day");
    expect(r.timeline.buckets.map((b) => b.requests)).toEqual([1, 0, 0, 0, 0, 1]);
    expect(new Date(r.timeline.buckets[0]?.start ?? 0).getHours()).toBe(0);
  });

  it("gives an empty timeline for an empty log", () => {
    expect(buildReport([]).timeline.buckets).toEqual([]);
  });
});

describe("dashboard", () => {
  const base = {
      provider: "anthropic", endpoint: "messages", path: "/v1/messages", status: 200, model: "claude-opus-5-5", stream: 0, latency_ms: 900,
      ttfb_ms: 100, input_tokens: 10, output_tokens: 20, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0.001, stop_reason: "end_turn",
      eligible: 1, ineligible_reason: null, partition_key: "p", context_key: "c", turns: 1, output_hash: "o", output_text: null, tenant: "t",
    bytes: 10, aborted: 0, capture_error: null,
  } satisfies Omit<RequestRow, "ts" | "exact_key" | "norm_key" | "user_text">;

  it("lists the latest requests newest first and shortens long questions", () => {
    const long = "word ".repeat(100).trim();
    const data = dashboardData(
      [
        { ...base, ts: 1, exact_key: "A", norm_key: "N", user_text: long },
        { ...base, ts: 2, exact_key: "A", norm_key: "N", user_text: long },
        { ...base, ts: 3, exact_key: "B", norm_key: "M", user_text: null, eligible: 0, ineligible_reason: "refusal" },
      ],
      "/tmp/shadow.db",
      { proxy: true, storeText: true },
      new Date(10),
    );
    expect(data).toMatchObject({ proxy: true, storeText: true, loggedRequests: 3 });
    expect(data.recent.map((r) => r.outcome)).toEqual(["ineligible", "exact", "miss"]);
    expect(data.recent[0]).toMatchObject({ reason: "refusal", question: null });
    expect(data.recent[1]?.question?.length).toBe(241);
    expect(data.recent[1]?.question?.endsWith("…")).toBe(true);
    expect(data.report.exact.hits).toBe(1);
  });

  it("reads the range from the address and falls back to 7 days", () => {
    expect(parseRange("24h")).toBe("24h");
    expect(parseRange("3m")).toBe("3m");
    for (const bad of [null, undefined, "", "1y", "toString", "__proto__"]) expect(parseRange(bad)).toBe("7d");
  });

  it("starts each range on a whole hour or day and charts it in 24 hours, 7 or 30 days, or 13 weeks", () => {
    const now = new Date(2026, 11, 7, 15, 42, 10);
    expect(rangeStart("24h", now)).toBe(new Date(2026, 11, 6, 16).getTime());
    expect(rangeStart("7d", now)).toBe(new Date(2026, 11, 1).getTime());
    expect(rangeStart("30d", now)).toBe(new Date(2026, 10, 8).getTime());
    expect(rangeStart("3m", now)).toBe(new Date(2026, 8, 8).getTime());
    const expected = { "24h": ["hour", 24], "7d": ["day", 7], "30d": ["day", 30], "3m": ["week", 13] } as const;
    for (const [key, [unit, count]] of Object.entries(expected)) {
      const data = dashboardData([], "/tmp/shadow.db", { proxy: false }, now, parseRange(key));
      expect(data.range).toMatchObject({ key, unit, from: rangeStart(parseRange(key), now), to: now.getTime() });
      expect(data.report.timeline.unit).toBe(unit);
      expect(data.report.timeline.buckets).toHaveLength(count);
      expect(data.report.timeline.buckets[0]?.start).toBe(data.range.from);
      expect(data.loggedRequests).toBe(0);
    }
  });

  it("counts only the range, compares it with the period before, and finds repeats of older requests", () => {
    const now = new Date(2026, 11, 7, 12);
    const day = 86_400_000;
    const from = rangeStart("7d", now);
    const at = (ts: number, key: string, cost = 0.01) => ({ ...base, ts, exact_key: key, norm_key: `n-${key}`, user_text: key, cost_usd: cost });
    const rows = [
      at(from - 30 * day, "old"), // before both periods: only a source for repeats
      at(from - 3 * day, "A", 0.02), // previous period: a miss
      at(from - 2 * day, "A", 0.02), // previous period: an exact repeat
      at(from + day, "old", 0.05), // in range: repeats a request from a month ago
      at(from + 2 * day, "B"),
      at(from + 2 * day + 1, "B"),
      at(from + 3 * day, "C"),
    ];
    const data = dashboardData(rows, "/tmp/shadow.db", { proxy: true }, now, "7d");
    expect(data.loggedRequests).toBe(7);
    expect(data.report.totals.requests).toBe(4);
    expect(data.report.exact.hits).toBe(2);
    expect(data.report.exact.savedUsd).toBeCloseTo(0.06);
    expect(data.recent.map((r) => r.question)).toEqual(["C", "B", "B", "old"]);
    expect(data.previous).toMatchObject({ from: from - (now.getTime() - from), to: from, requests: 2, eligible: 2, hits: 1 });
    expect(data.previous.costUsd).toBeCloseTo(0.04);
    expect(data.previous.savedUsd).toBeCloseTo(0.02);
    const days = data.report.timeline.buckets;
    expect(days.map((b) => b.requests)).toEqual([0, 1, 2, 1, 0, 0, 0]);
    expect(days[2]?.exactHits).toBe(1);

    const redacted = dashboardData(rows, "/tmp/shadow.db", { proxy: true, storeText: false }, now, "7d");
    expect(redacted.recent.every((r) => r.question === null)).toBe(true);
    expect(redacted.report.nearRepeats.textAvailable).toBe(false);
  });

  it("sets owner-only permissions on SQLite files and detects stored plaintext rows", () => {
    const dir = mkdtempSync(join(tmpdir(), "ic-store-perm-"));
    const dbFile = join(dir, "nested", "shadow.db");
    const store = new Store(dbFile);
    try {
      expect(store.hasStoredText()).toBe(false);
      store.insert({
        ts: Date.now(),
        provider: "anthropic",
        endpoint: "messages",
        path: "/v1/messages",
        status: 200,
        model: "claude-opus-5-5",
        stream: 0,
        latency_ms: 100,
        ttfb_ms: null,
        input_tokens: 10,
        output_tokens: 5,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        cost_usd: 0.001,
        stop_reason: "end_turn",
        eligible: 1,
        ineligible_reason: null,
        exact_key: "ex",
        partition_key: "p",
        context_key: "c",
        norm_key: "n",
        turns: 1,
        user_text: "hello",
        output_hash: "oh",
        output_text: "hi",
        tenant: "t",
        bytes: 10,
        aborted: 0,
        capture_error: null,
      });
      expect(store.hasStoredText()).toBe(true);
      if (process.platform !== "win32") {
        expect(statSync(join(dir, "nested")).mode & 0o777).toBe(0o700);
        expect(statSync(dbFile).mode & 0o777).toBe(0o600);
      }
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("answers only requests addressed to this machine", () => {
    for (const host of ["localhost:8787", "127.0.0.1:1", "[::1]:8787", "LOCALHOST"]) expect(isLocalHost(host)).toBe(true);
    for (const host of [undefined, "", "evil.example", "app.localhost:3000", "localhost.evil.example", "127.0.0.2", "[::2]:8787", "[::1]junk", "localhost:99999"]) {
      expect(isLocalHost(host)).toBe(false);
    }
  });
});

describe("standalone packaging", () => {
  it("keeps packages/cache/src/prices.json identical to packages/engine/src/pricing/prices.json", () => {
    const cachePrices = readFileSync(new URL("../src/prices.json", import.meta.url), "utf8");
    const enginePrices = readFileSync(new URL("../../engine/src/pricing/prices.json", import.meta.url), "utf8");
    expect(cachePrices).toBe(enginePrices);
  });
});

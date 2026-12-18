import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createProxy } from "../src/proxy.ts";
import { Store, type RequestRow } from "../src/store.ts";
import { buildReport } from "../src/report.ts";
import { startFakeUpstream, type FakeUpstream } from "./fake-upstream.ts";

let upstream: FakeUpstream;
let store: Store;
let server: Server;
let base: string;
const recordErrors: unknown[] = [];

beforeAll(async () => {
  upstream = await startFakeUpstream();
  store = new Store(":memory:");
  server = createProxy({
    store,
    anthropicUpstream: upstream.url,
    openaiUpstream: upstream.url,
    onRecordError: (e) => recordErrors.push(e),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await upstream.close();
  store.close();
});

beforeEach(() => {
  store.db.exec("DELETE FROM requests");
  upstream.seen.length = 0;
  upstream.sent.length = 0;
});

async function rows(count: number): Promise<RequestRow[]> {
  for (let i = 0; i < 200; i++) {
    const all = store.all();
    if (all.length >= count) return all;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`expected ${count} rows, got ${store.all().length}`);
}

const anthropicHeaders = { "content-type": "application/json", "x-api-key": "sk-ant-test-key", "anthropic-version": "2023-06-01" };
const openaiHeaders = { "content-type": "application/json", authorization: "Bearer sk-openai-test-key" };

function messages(text: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ model: "claude-opus-5-5", max_tokens: 1024, system: "Be brief.", messages: [{ role: "user", content: text }], ...extra });
}

describe("pass-through", () => {
  it("forwards an Anthropic request unchanged and returns the upstream body byte for byte", async () => {
    const body = messages("What is the capital of France?");
    const res = await fetch(`${base}/v1/messages?beta=true`, { method: "POST", headers: anthropicHeaders, body });
    const received = Buffer.from(await res.arrayBuffer());

    expect(res.status).toBe(200);
    expect(received.equals(upstream.sent[0]!)).toBe(true);
    expect(res.headers.get("request-id")).toBe("req_fake");
    const seen = upstream.seen[0]!;
    expect(seen.path).toBe("/v1/messages?beta=true");
    expect(seen.body).toBe(body);
    expect(seen.headers["x-api-key"]).toBe("sk-ant-test-key");
    expect(seen.headers["anthropic-version"]).toBe("2023-06-01");
    expect(seen.headers.host).toBe(new URL(upstream.url).host);
  });

  it("streams Anthropic SSE through unchanged", async () => {
    const res = await fetch(`${base}/v1/messages`, { method: "POST", headers: anthropicHeaders, body: messages("hello there friend", { stream: true }) });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const received = Buffer.from(await res.arrayBuffer());
    expect(received.equals(upstream.sent[0]!)).toBe(true);
  });

  it("delivers stream events before the upstream finishes", async () => {
    const started = performance.now();
    const res = await fetch(`${base}/v1/messages`, { method: "POST", headers: anthropicHeaders, body: messages("slow stream please", { stream: true }) });
    const reader = res.body!.getReader();
    const first = await reader.read();
    const firstAt = performance.now() - started;
    while (!(await reader.read()).done) {
      /* drain */
    }
    const total = performance.now() - started;
    expect(first.done).toBe(false);
    // The fake waits 50 ms between its 8 events, so a buffering proxy would show the first byte near the end.
    expect(firstAt).toBeLessThan(total / 2);
  });

  it("decodes a gzip upstream body and drops the stale encoding header", async () => {
    const res = await fetch(`${base}/v1/messages`, { method: "POST", headers: anthropicHeaders, body: messages("gzip me please") });
    expect(res.headers.get("content-encoding")).toBeNull();
    const received = Buffer.from(await res.arrayBuffer());
    expect(received.equals(upstream.sent[0]!)).toBe(true);
    const [row] = await rows(1);
    expect(row!.eligible).toBe(1);
  });

  it("passes error statuses and their headers through", async () => {
    const res = await fetch(`${base}/v1/messages`, { method: "POST", headers: anthropicHeaders, body: messages("rate limit me") });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("1");
    const [row] = await rows(1);
    expect(row!.ineligible_reason).toBe("error_status");
  });

  it("strips set-cookie from upstream responses and browser cookies and hop-by-hop headers from forwarded requests", async () => {
    const { port } = server.address() as AddressInfo;
    const { status, headers } = await new Promise<{ status: number; headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path: "/v1/messages",
          method: "POST",
          headers: {
            ...anthropicHeaders,
            cookie: "ic_dash_session=secret-cookie",
            connection: "keep-alive, x-hop-secret",
            "x-hop-secret": "drop-me",
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
        },
      );
      req.on("error", reject);
      req.end(messages("cookies"));
    });
    expect(status).toBe(200);
    expect(headers["set-cookie"]).toBeUndefined();
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(upstream.seen[0]!.headers.cookie).toBeUndefined();
    expect(upstream.seen[0]!.headers["x-hop-secret"]).toBeUndefined();
  });

  it("blocks path traversal escapes on proxied routes without contacting upstream", async () => {
    for (const bad of ["/v1/../admin", "/v1/%2e%2e/admin", "/openai/v1/../admin", "/openai/v1/%2e%2e/secret"]) {
      const status = await new Promise<number>((resolve, reject) => {
        const { port } = server.address() as AddressInfo;
        const req = request({ host: "127.0.0.1", port, path: bad, method: "POST", headers: anthropicHeaders }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end(messages("probe"));
      });
      expect(status).toBe(404);
    }
    expect(upstream.seen).toHaveLength(0);
  });

  it("rejects request bodies exceeding maxRequestBodyBytes with 413", async () => {
    const capped = createProxy({ store, anthropicUpstream: upstream.url, maxRequestBodyBytes: 64 });
    await new Promise<void>((resolve) => capped.listen(0, "127.0.0.1", resolve));
    const res = await fetch(`http://127.0.0.1:${(capped.address() as AddressInfo).port}/v1/messages`, {
      method: "POST",
      headers: anthropicHeaders,
      body: messages("x".repeat(200)),
    });
    expect(res.status).toBe(413);
    expect(upstream.seen).toHaveLength(0);
    await new Promise<void>((resolve) => capped.close(() => resolve()));
  });

  it("rejects non-loopback Host headers on proxy API routes against DNS rebinding", async () => {
    const { port } = server.address() as AddressInfo;
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: "/v1/messages", method: "POST", headers: { ...anthropicHeaders, host: "rebound.example:80" } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end(messages("hello"));
    });
    expect(status).toBe(403);
    expect(upstream.seen).toHaveLength(0);
  });

  it("forwards GET requests on other endpoints and logs them as other_endpoint", async () => {
    const res = await fetch(`${base}/v1/models`, { headers: anthropicHeaders });
    expect(await res.json()).toEqual({ data: [{ id: "claude-opus-5-5" }] });
    const [row] = await rows(1);
    expect(row!.endpoint).toBe("other");
    expect(row!.ineligible_reason).toBe("other_endpoint");
  });

  it("returns 502 without leaking upstream URL when the upstream cannot be reached", async () => {
    const dead = createProxy({ store, anthropicUpstream: "http://127.0.0.1:1" });
    await new Promise<void>((resolve) => dead.listen(0, "127.0.0.1", resolve));
    const res = await fetch(`http://127.0.0.1:${(dead.address() as AddressInfo).port}/v1/messages`, {
      method: "POST",
      headers: anthropicHeaders,
      body: messages("anyone there?"),
    });
    expect(res.status).toBe(502);
    const body = await res.text();
    expect(body).not.toContain("127.0.0.1:1");
    const [row] = await rows(1);
    expect(row!.ineligible_reason).toBe("upstream_error");
    await new Promise<void>((resolve) => dead.close(() => resolve()));
  });

  it("answers 404 for unknown routes without contacting the upstream", async () => {
    const res = await fetch(`${base}/somewhere`);
    expect(res.status).toBe(404);
    expect(upstream.seen).toHaveLength(0);
  });

  it("stops the upstream stream when the client goes away, and logs the request as aborted", async () => {
    const before = upstream.closedEarly;
    const controller = new AbortController();
    const res = await fetch(`${base}/v1/messages`, {
      method: "POST",
      headers: anthropicHeaders,
      body: messages("slow stream please", { stream: true }),
      signal: controller.signal,
    });
    const reader = res.body!.getReader();
    await reader.read();
    controller.abort();
    const [row] = await rows(1);
    expect(row!.aborted).toBe(1);
    expect(row!.ineligible_reason).toBe("aborted");
    for (let i = 0; i < 100 && upstream.closedEarly === before; i++) await new Promise((r) => setTimeout(r, 10));
    expect(upstream.closedEarly).toBeGreaterThan(before);
  });
});

describe("recording", () => {
  it("records an Anthropic answer with tokens, cost and keys, and never the API key", async () => {
    await fetch(`${base}/v1/messages`, { method: "POST", headers: anthropicHeaders, body: messages("What is the capital of France?") });
    const [row] = await rows(1);
    expect(row).toMatchObject({
      provider: "anthropic",
      endpoint: "messages",
      model: "claude-opus-5-5",
      status: 200,
      eligible: 1,
      stop_reason: "end_turn",
      input_tokens: 1000,
      output_tokens: 200,
      cache_read_tokens: 5000,
      user_text: "What is the capital of France?",
      output_text: "Paris is the capital of France.",
    });
    // claude-opus-5-5: $4 input, $20 output, $0.20 cache read per million tokens.
    expect(row!.cost_usd).toBeCloseTo((1000 * 4 + 200 * 20 + 5000 * 0.2) / 1e6, 10);
    expect(JSON.stringify(store.all())).not.toContain("sk-ant-test-key");
    expect(row!.tenant).toMatch(/^[0-9a-f]{16}$/);
  });

  it("records a streamed Anthropic answer the same way as a plain one", async () => {
    await fetch(`${base}/v1/messages`, { method: "POST", headers: anthropicHeaders, body: messages("What is the capital of France?", { stream: true }) }).then((r) => r.text());
    const [row] = await rows(1);
    expect(row).toMatchObject({ stream: 1, eligible: 1, stop_reason: "end_turn", input_tokens: 1000, output_tokens: 200, cache_read_tokens: 5000 });
    expect(row!.output_text).toBe("Paris is the capital of France.");
    expect(row!.ttfb_ms).not.toBeNull();
  });

  it("marks tool use as not cacheable", async () => {
    await fetch(`${base}/v1/messages`, { method: "POST", headers: anthropicHeaders, body: messages("use a tool for this") });
    const [row] = await rows(1);
    expect(row).toMatchObject({ eligible: 0, ineligible_reason: "tool_use" });
  });

  it("records OpenAI chat streams, counting cached prompt tokens separately", async () => {
    const body = JSON.stringify({ model: "gpt-5.5", stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: "What is the capital of France?" }] });
    await fetch(`${base}/openai/v1/chat/completions`, { method: "POST", headers: openaiHeaders, body }).then((r) => r.text());
    expect(upstream.seen[0]!.path).toBe("/v1/chat/completions");
    expect(upstream.seen[0]!.headers.authorization).toBe("Bearer sk-openai-test-key");
    const [row] = await rows(1);
    expect(row).toMatchObject({ provider: "openai", endpoint: "chat", eligible: 1, input_tokens: 1000, cache_read_tokens: 2000, output_tokens: 100 });
    // gpt-5.5: $5 input, $0.50 cached input, $30 output per million tokens.
    expect(row!.cost_usd).toBeCloseTo((1000 * 5 + 2000 * 0.5 + 100 * 30) / 1e6, 10);
  });

  it("records OpenAI Responses streams, as Codex sends them", async () => {
    const body = JSON.stringify({ model: "gpt-5.5", stream: true, instructions: "You are a coding agent.", input: [{ role: "user", content: [{ type: "input_text", text: "What is the capital of France?" }] }] });
    await fetch(`${base}/openai/v1/responses`, { method: "POST", headers: openaiHeaders, body }).then((r) => r.text());
    const [row] = await rows(1);
    expect(row).toMatchObject({ endpoint: "responses", eligible: 1, stop_reason: "completed", input_tokens: 4000, output_tokens: 300 });
    expect(row!.output_text).toBe("Paris is the capital of France.");
  });

  it("stores no text with storeText off and hides legacy text from dashboard endpoints", async () => {
    // Seed a legacy row with stored text before starting a hashes-only proxy on the same store.
    await fetch(`${base}/v1/messages`, { method: "POST", headers: anthropicHeaders, body: messages("Legacy secret prompt") });
    await rows(1);

    const hashesOnly = createProxy({ store, anthropicUpstream: upstream.url, storeText: false });
    await new Promise<void>((resolve) => hashesOnly.listen(0, "127.0.0.1", resolve));
    const hashesBase = `http://127.0.0.1:${(hashesOnly.address() as AddressInfo).port}`;
    await fetch(`${hashesBase}/v1/messages`, {
      method: "POST",
      headers: anthropicHeaders,
      body: messages("What is the capital of France?"),
    });
    const all = await rows(2);
    const second = all[1]!;
    expect(second.user_text).toBeNull();
    expect(second.output_text).toBeNull();
    expect(second.output_hash).not.toBeNull();
    expect(JSON.stringify(second)).not.toContain("France");

    const dataRes = (await (await fetch(`${hashesBase}/_inferencache/data`)).json()) as {
      report: { nearRepeats: { textAvailable: boolean } };
      recent: Array<{ question: string | null }>;
    };
    expect(dataRes.report.nearRepeats.textAvailable).toBe(false);
    expect(dataRes.recent.every((r) => r.question === null)).toBe(true);
    expect(JSON.stringify(dataRes)).not.toContain("Legacy secret prompt");

    const reportRes = (await (await fetch(`${hashesBase}/_inferencache/report`)).json()) as {
      nearRepeats: { textAvailable: boolean };
    };
    expect(reportRes.nearRepeats.textAvailable).toBe(false);

    await new Promise<void>((resolve) => hashesOnly.close(() => resolve()));
  });

  it("finds the repeat when the same question is asked twice, streamed once and not the other time", async () => {
    await fetch(`${base}/v1/messages`, { method: "POST", headers: anthropicHeaders, body: messages("What is the capital of France?") });
    await fetch(`${base}/v1/messages`, { method: "POST", headers: anthropicHeaders, body: messages("What is the capital of France?", { stream: true }) }).then((r) => r.text());
    await fetch(`${base}/v1/messages`, { method: "POST", headers: anthropicHeaders, body: messages("what is the capital of france") });
    const report = buildReport(await rows(3));
    expect(report.exact.hits).toBe(1);
    expect(report.exact.sameAnswer).toBe(1);
    expect(report.normalized.hits).toBe(1);
    expect(recordErrors).toEqual([]);
  });

  it("serves the dashboard page and its data", async () => {
    await fetch(`${base}/v1/messages`, { method: "POST", headers: anthropicHeaders, body: messages("What is the capital of France?") });
    await rows(1);

    const page = await fetch(`${base}/dashboard`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    const csp = page.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(await page.text()).toContain("What a cache would have done");

    const css = await fetch(`${base}/_inferencache/dashboard.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toContain("text/css");
    expect(css.headers.get("x-content-type-options")).toBe("nosniff");

    const js = await fetch(`${base}/_inferencache/dashboard.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("javascript");
    expect(js.headers.get("x-content-type-options")).toBe("nosniff");

    const root = await fetch(`${base}/`, { redirect: "manual" });
    expect(root.status).toBe(302);
    expect(root.headers.get("location")).toBe("/dashboard");

    for (const old of ["/_inferencache", "/_inferencache/"]) {
      const moved = await fetch(`${base}${old}`, { redirect: "manual" });
      expect(moved.status).toBe(308);
      expect(moved.headers.get("location")).toBe("/dashboard");
    }
    expect((await fetch(`${base}/dashboard/`)).status).toBe(200);
    expect((await fetch(`${base}/dashboardx`)).status).toBe(404);

    const logo = await fetch(`${base}/_inferencache/logo.png`);
    expect(logo.headers.get("content-type")).toBe("image/png");
    expect((await logo.arrayBuffer()).byteLength).toBeGreaterThan(100);

    const data = (await (await fetch(`${base}/_inferencache/data`)).json()) as { proxy: boolean; proxyUrl: string; recent: Array<{ outcome: string; question: string }> };
    expect(data.proxy).toBe(true);
    expect(data.proxyUrl).toBe(`http://localhost:${(server.address() as AddressInfo).port}`);
    expect(data.recent).toHaveLength(1);
    expect(data.recent[0]).toMatchObject({ outcome: "miss", question: "What is the capital of France?" });

    expect((await fetch(`${base}/_inferencache/data`, { method: "POST" })).status).toBe(405);
    expect(upstream.seen).toHaveLength(1);
  });

  it("refuses the dashboard to requests addressed to another host name or cross-site fetches", async () => {
    const { port } = server.address() as AddressInfo;
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: "/_inferencache/data", headers: { host: "rebound.example:80" } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(403);

    const crossSite = await fetch(`${base}/_inferencache/data`, {
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(crossSite.status).toBe(403);

    const evilOrigin = await fetch(`${base}/_inferencache/data`, {
      headers: { origin: "https://evil.example" },
    });
    expect(evilOrigin.status).toBe(403);
  });

  it("serves the report and health endpoints", async () => {
    const health = (await (await fetch(`${base}/_inferencache/health`)).json()) as { mode: string };
    expect(health.mode).toBe("shadow");
    const report = (await (await fetch(`${base}/_inferencache/report`)).json()) as { totals: { requests: number } };
    expect(report.totals.requests).toBe(0);
  });
});

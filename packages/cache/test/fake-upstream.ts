// A stand-in for the Anthropic and OpenAI APIs, shaped after their documented response formats.
// It exercises the proxy's plumbing; it says nothing about how real traffic behaves.
import { createServer, type IncomingMessage, type Server } from "node:http";
import { gzipSync } from "node:zlib";
import type { AddressInfo } from "node:net";

export interface Seen {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  body: string;
}

export interface FakeUpstream {
  url: string;
  seen: Seen[];
  /** Exact bytes sent for each request, in order, before any compression. */
  sent: Buffer[];
  /** Set when a client went away before a streamed response finished. */
  closedEarly: number;
  close(): Promise<void>;
}

const sse = (events: Array<[string | null, unknown]>): string[] =>
  events.map(([event, data]) => `${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);

function anthropicJson(text: string, toolUse: boolean): unknown {
  return {
    id: "msg_fake",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: toolUse
      ? [{ type: "text", text }, { type: "tool_use", id: "toolu_1", name: "lookup", input: { q: "x" } }]
      : [{ type: "text", text }],
    stop_reason: toolUse ? "tool_use" : "end_turn",
    usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 },
  };
}

function anthropicSse(text: string): string[] {
  const half = Math.floor(text.length / 2);
  return sse([
    ["message_start", { type: "message_start", message: { id: "msg_fake", model: "claude-opus-5-5", usage: { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["ping", { type: "ping" }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text.slice(0, half) } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text.slice(half) } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 200 } }],
    ["message_stop", { type: "message_stop" }],
  ]);
}

function chatSse(text: string): string[] {
  return sse([
    [null, { id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] }],
    [null, { id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }],
    [null, { id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }],
    [null, { id: "c1", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 3000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 2000 } } }],
    [null, "[DONE]"],
  ]);
}

function responsesSse(text: string): string[] {
  const response = {
    id: "resp_1",
    object: "response",
    status: "completed",
    model: "gpt-5.5",
    output: [
      { type: "reasoning", id: "rs_1", summary: [] },
      { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] },
    ],
    usage: { input_tokens: 4000, output_tokens: 300, input_tokens_details: { cached_tokens: 0 } },
  };
  return sse([
    ["response.created", { type: "response.created", response: { ...response, status: "in_progress", output: [] } }],
    ["response.output_text.delta", { type: "response.output_text.delta", delta: text }],
    ["response.completed", { type: "response.completed", response }],
  ]);
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function startFakeUpstream(): Promise<FakeUpstream> {
  const seen: Seen[] = [];
  const sent: Buffer[] = [];
  const state = { closedEarly: 0 };

  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    seen.push({ method: req.method ?? "", path: req.url ?? "", headers: req.headers, body });
    const parsed = body ? (JSON.parse(body) as { stream?: boolean; messages?: unknown[]; input?: unknown }) : {};
    const prompt = body;
    const answer = prompt.includes("capital of France") ? "Paris is the capital of France." : "A fake answer from the fake upstream.";

    if (prompt.includes("rate limit me")) {
      const out = Buffer.from(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "slow down" } }));
      sent.push(out);
      res.writeHead(429, { "content-type": "application/json", "retry-after": "1" });
      return res.end(out);
    }

    let events: string[] | null = null;
    let json: unknown = null;
    const path = (req.url ?? "").split("?")[0];
    if (path === "/v1/messages") {
      if (parsed.stream) events = anthropicSse(answer);
      else json = anthropicJson(answer, prompt.includes("use a tool"));
    } else if (path === "/v1/chat/completions") {
      events = chatSse(answer);
    } else if (path === "/v1/responses") {
      events = responsesSse(answer);
    } else if (path === "/v1/models") {
      json = { data: [{ id: "claude-opus-5-5" }] };
    } else {
      res.writeHead(404);
      return res.end();
    }

    if (json !== null) {
      const out = Buffer.from(JSON.stringify(json));
      sent.push(out);
      if (prompt.includes("gzip me")) {
        res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip", "request-id": "req_fake" });
        return res.end(gzipSync(out));
      }
      res.writeHead(200, { "content-type": "application/json", "request-id": "req_fake", "set-cookie": ["a=1", "b=2"] });
      return res.end(out);
    }

    sent.push(Buffer.from((events ?? []).join("")));
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    let closed = false;
    res.on("close", () => {
      if (!res.writableFinished) {
        closed = true;
        state.closedEarly++;
      }
    });
    const slow = prompt.includes("slow stream");
    for (const event of events ?? []) {
      if (closed) return;
      res.write(event);
      await wait(slow ? 50 : 2);
    }
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    sent,
    get closedEarly() {
      return state.closedEarly;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

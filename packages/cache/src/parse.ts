// Reads the parts of a request and response that shadow mode needs, for three APIs:
// Anthropic Messages, OpenAI Chat Completions and OpenAI Responses (what Codex uses).
// Anything unexpected becomes "unknown" rather than an exception: the proxy must never fail on a body it cannot read.

export type Provider = "anthropic" | "openai";
export type Endpoint = "messages" | "chat" | "responses" | "other";

export interface RequestInfo {
  model: string | null;
  stream: boolean;
  /** System prompt or instructions, as canonical text. Part of the partition: a different system prompt is a different question. */
  system: string;
  /** Tool definitions, as canonical JSON. */
  tools: string;
  /** Every message except the last, as canonical JSON: the conversation the question was asked in. */
  context: string;
  /** Text of the last user turn, or null when the last turn has no text (for example only a tool result). */
  userText: string | null;
  turns: number;
  /** The last turn carries a tool result, so the answer depends on what a tool returned: never cacheable. */
  hasToolResult: boolean;
}

export type Outcome = "final" | "tool_use" | "refusal" | "max_tokens" | "pause" | "error" | "unknown";

export interface ResponseInfo {
  outcome: Outcome;
  stopReason: string | null;
  text: string;
  usage: Usage;
}

/** Billed tokens. `input` is uncached input only, for both providers, so the price table applies directly. */
export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

type Json = Record<string, unknown>;

const emptyUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 });

function obj(value: unknown): Json | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
}
function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function endpointOf(provider: Provider, path: string): Endpoint {
  const p = path.split("?")[0] ?? "";
  if (provider === "anthropic" && p === "/v1/messages") return "messages";
  if (provider === "openai" && p === "/v1/chat/completions") return "chat";
  if (provider === "openai" && p === "/v1/responses") return "responses";
  return "other";
}

/** Text out of a content field that is either a string or a list of blocks. */
function contentText(content: unknown, textTypes: ReadonlySet<string>): string {
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const block of arr(content)) {
    const b = obj(block);
    if (b && textTypes.has(String(b["type"])) && typeof b["text"] === "string") parts.push(b["text"]);
  }
  return parts.join("\n");
}

const ANTHROPIC_TEXT = new Set(["text"]);
const CHAT_TEXT = new Set(["text"]);
const RESPONSES_TEXT = new Set(["input_text", "output_text", "text"]);

export function parseRequest(endpoint: Endpoint, body: Json): RequestInfo {
  const model = str(body["model"]);
  const stream = body["stream"] === true;
  const tools = JSON.stringify(body["tools"] ?? null);

  if (endpoint === "messages") {
    const messages = arr(body["messages"]);
    const last = obj(messages.at(-1));
    const lastIsUser = last?.["role"] === "user";
    const hasToolResult = lastIsUser && arr(last?.["content"]).some((b) => obj(b)?.["type"] === "tool_result");
    const text = lastIsUser ? contentText(last?.["content"], ANTHROPIC_TEXT) : "";
    return {
      model,
      stream,
      system: JSON.stringify(body["system"] ?? null),
      tools,
      context: JSON.stringify(messages.slice(0, -1)),
      userText: text.trim() ? text : null,
      turns: messages.length,
      hasToolResult,
    };
  }

  if (endpoint === "chat") {
    const messages = arr(body["messages"]);
    const system = messages.filter((m) => ["system", "developer"].includes(String(obj(m)?.["role"])));
    const rest = messages.filter((m) => !["system", "developer"].includes(String(obj(m)?.["role"])));
    const last = obj(rest.at(-1));
    const role = last?.["role"];
    const text = role === "user" ? contentText(last?.["content"], CHAT_TEXT) : "";
    return {
      model,
      stream,
      system: JSON.stringify(system),
      tools,
      context: JSON.stringify(rest.slice(0, -1)),
      userText: text.trim() ? text : null,
      turns: rest.length,
      hasToolResult: role === "tool" || role === "function",
    };
  }

  if (endpoint === "responses") {
    const input = body["input"];
    const items = typeof input === "string" ? [{ role: "user", content: input }] : arr(input);
    const last = obj(items.at(-1));
    const lastType = str(last?.["type"]);
    const hasToolResult = lastType !== null && lastType.endsWith("_output");
    const text = last?.["role"] === "user" ? contentText(last?.["content"], RESPONSES_TEXT) : "";
    // A previous_response_id pulls in a stored conversation, so it is part of the context.
    const context = { previous: body["previous_response_id"] ?? null, items: items.slice(0, -1) };
    return {
      model,
      stream,
      system: JSON.stringify(body["instructions"] ?? null),
      tools,
      context: JSON.stringify(context),
      userText: text.trim() ? text : null,
      turns: items.length,
      hasToolResult,
    };
  }

  return { model, stream, system: "null", tools, context: "[]", userText: null, turns: 0, hasToolResult: false };
}

/** Server-sent events as (event name, parsed data) pairs. Data that is not JSON, like OpenAI's `[DONE]`, is skipped. */
export function parseSse(raw: string): Array<{ event: string | null; data: Json }> {
  const out: Array<{ event: string | null; data: Json }> = [];
  for (const block of raw.replace(/\r\n/g, "\n").split("\n\n")) {
    let event: string | null = null;
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length === 0) continue;
    try {
      const parsed = obj(JSON.parse(data.join("\n")));
      if (parsed) out.push({ event, data: parsed });
    } catch {
      // [DONE] and keep-alives
    }
  }
  return out;
}

function anthropicUsage(usage: Json | null, into: Usage): void {
  if (!usage) return;
  if ("input_tokens" in usage) into.input = num(usage["input_tokens"]);
  if ("output_tokens" in usage) into.output = num(usage["output_tokens"]);
  if ("cache_read_input_tokens" in usage) into.cacheRead = num(usage["cache_read_input_tokens"]);
  const creation = obj(usage["cache_creation"]);
  if (creation) {
    into.cacheWrite5m = num(creation["ephemeral_5m_input_tokens"]);
    into.cacheWrite1h = num(creation["ephemeral_1h_input_tokens"]);
  } else if ("cache_creation_input_tokens" in usage) {
    into.cacheWrite5m = num(usage["cache_creation_input_tokens"]);
  }
}

function anthropicOutcome(stopReason: string | null, sawToolUse: boolean): Outcome {
  if (sawToolUse || stopReason === "tool_use") return "tool_use";
  switch (stopReason) {
    case "end_turn":
    case "stop_sequence":
      return "final";
    case "refusal":
      return "refusal";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "max_tokens";
    case "pause_turn":
      return "pause";
    default:
      return "unknown";
  }
}

function parseAnthropic(raw: string, streamed: boolean): ResponseInfo {
  const usage = emptyUsage();
  if (!streamed) {
    const body = obj(JSON.parse(raw));
    if (!body) throw new Error("not an object");
    const content = arr(body["content"]);
    const sawToolUse = content.some((b) => String(obj(b)?.["type"]).endsWith("tool_use"));
    const stopReason = str(body["stop_reason"]);
    anthropicUsage(obj(body["usage"]), usage);
    return { outcome: anthropicOutcome(stopReason, sawToolUse), stopReason, text: contentText(content, ANTHROPIC_TEXT), usage };
  }
  let stopReason: string | null = null;
  let sawToolUse = false;
  let sawError = false;
  const text: string[] = [];
  for (const { data } of parseSse(raw)) {
    switch (data["type"]) {
      case "message_start":
        anthropicUsage(obj(obj(data["message"])?.["usage"]), usage);
        break;
      case "content_block_start":
        if (String(obj(data["content_block"])?.["type"]).endsWith("tool_use")) sawToolUse = true;
        break;
      case "content_block_delta": {
        const delta = obj(data["delta"]);
        if (delta?.["type"] === "text_delta" && typeof delta["text"] === "string") text.push(delta["text"]);
        break;
      }
      case "message_delta":
        stopReason = str(obj(data["delta"])?.["stop_reason"]) ?? stopReason;
        // The final usage is cumulative; it overrides the counts from message_start where present.
        anthropicUsage(obj(data["usage"]), usage);
        break;
      case "error":
        sawError = true;
        break;
    }
  }
  const outcome = sawError ? "error" : anthropicOutcome(stopReason, sawToolUse);
  return { outcome, stopReason, text: text.join(""), usage };
}

function openaiUsage(usage: Json | null, into: Usage, inputKey: string, outputKey: string, detailsKey: string): void {
  if (!usage) return;
  const cached = num(obj(usage[detailsKey])?.["cached_tokens"]);
  into.input = Math.max(0, num(usage[inputKey]) - cached);
  into.cacheRead = cached;
  into.output = num(usage[outputKey]);
}

function chatOutcome(finish: string | null, sawToolCall: boolean, sawRefusal: boolean): Outcome {
  if (sawRefusal) return "refusal";
  if (sawToolCall || finish === "tool_calls" || finish === "function_call") return "tool_use";
  switch (finish) {
    case "stop":
      return "final";
    case "length":
      return "max_tokens";
    case "content_filter":
      return "refusal";
    default:
      return "unknown";
  }
}

function parseChat(raw: string, streamed: boolean): ResponseInfo {
  const usage = emptyUsage();
  if (!streamed) {
    const body = obj(JSON.parse(raw));
    if (!body) throw new Error("not an object");
    const choices = arr(body["choices"]);
    const choice = obj(choices[0]);
    const message = obj(choice?.["message"]);
    const finish = str(choice?.["finish_reason"]);
    openaiUsage(obj(body["usage"]), usage, "prompt_tokens", "completion_tokens", "prompt_tokens_details");
    const outcome =
      choices.length > 1
        ? "unknown" // n > 1 asks for several answers; a cache would return one
        : chatOutcome(finish, arr(message?.["tool_calls"]).length > 0 || obj(message?.["function_call"]) !== null, !!str(message?.["refusal"]));
    return { outcome, stopReason: finish, text: contentText(message?.["content"], CHAT_TEXT), usage };
  }
  let finish: string | null = null;
  let sawToolCall = false;
  let sawRefusal = false;
  let manyChoices = false;
  const text: string[] = [];
  for (const { data } of parseSse(raw)) {
    for (const c of arr(data["choices"])) {
      const choice = obj(c);
      if (num(choice?.["index"]) > 0) {
        manyChoices = true;
        continue;
      }
      const delta = obj(choice?.["delta"]);
      if (typeof delta?.["content"] === "string") text.push(delta["content"]);
      if (arr(delta?.["tool_calls"]).length > 0 || obj(delta?.["function_call"])) sawToolCall = true;
      if (str(delta?.["refusal"])) sawRefusal = true;
      finish = str(choice?.["finish_reason"]) ?? finish;
    }
    openaiUsage(obj(data["usage"]), usage, "prompt_tokens", "completion_tokens", "prompt_tokens_details");
  }
  return { outcome: manyChoices ? "unknown" : chatOutcome(finish, sawToolCall, sawRefusal), stopReason: finish, text: text.join(""), usage };
}

function responsesInfo(response: Json): ResponseInfo {
  const usage = emptyUsage();
  openaiUsage(obj(response["usage"]), usage, "input_tokens", "output_tokens", "input_tokens_details");
  const status = str(response["status"]);
  const text: string[] = [];
  let sawTool = false;
  let sawRefusal = false;
  for (const item of arr(response["output"])) {
    const it = obj(item);
    const type = str(it?.["type"]) ?? "";
    if (type === "message") {
      for (const part of arr(it?.["content"])) {
        const p = obj(part);
        if (p?.["type"] === "output_text" && typeof p["text"] === "string") text.push(p["text"]);
        if (p?.["type"] === "refusal") sawRefusal = true;
      }
    } else if (type !== "reasoning") {
      // function_call, web_search_call, computer_call, local_shell_call and the rest: the model acted, not answered.
      sawTool = true;
    }
  }
  let outcome: Outcome;
  if (sawRefusal) outcome = "refusal";
  else if (sawTool) outcome = "tool_use";
  else if (status === "completed") outcome = "final";
  else if (status === "incomplete") outcome = str(obj(response["incomplete_details"])?.["reason"]) === "content_filter" ? "refusal" : "max_tokens";
  else if (status === "failed") outcome = "error";
  else outcome = "unknown";
  return { outcome, stopReason: status, text: text.join(""), usage };
}

function parseResponses(raw: string, streamed: boolean): ResponseInfo {
  if (!streamed) {
    const body = obj(JSON.parse(raw));
    if (!body) throw new Error("not an object");
    return responsesInfo(body);
  }
  // The terminal event (response.completed, .incomplete or .failed) carries the whole response object.
  let final: Json | null = null;
  for (const { data } of parseSse(raw)) {
    const type = str(data["type"]) ?? "";
    if (["response.completed", "response.incomplete", "response.failed"].includes(type)) final = obj(data["response"]);
    if (type === "error") return { outcome: "error", stopReason: "error", text: "", usage: emptyUsage() };
  }
  if (!final) return { outcome: "unknown", stopReason: null, text: "", usage: emptyUsage() };
  return responsesInfo(final);
}

/** Throws when the body is not what the endpoint returns; the caller records that as not_json. */
export function parseResponse(endpoint: Endpoint, raw: string, streamed: boolean): ResponseInfo {
  switch (endpoint) {
    case "messages":
      return parseAnthropic(raw, streamed);
    case "chat":
      return parseChat(raw, streamed);
    case "responses":
      return parseResponses(raw, streamed);
    default:
      return { outcome: "unknown", stopReason: null, text: "", usage: emptyUsage() };
  }
}

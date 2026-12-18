import { exactKey, normalizeText, sha256 } from "./keys.ts";
import { endpointOf, parseRequest, parseResponse, type Provider, type ResponseInfo } from "./parse.ts";
import { costUsd } from "./pricing.ts";
import type { RequestRow } from "./store.ts";

/** Everything the proxy saw for one request, before any interpretation. */
export interface Exchange {
  ts: number;
  provider: Provider;
  path: string;
  method: string;
  requestBody: Buffer;
  status: number;
  responseContentType: string;
  /** The response as sent to the client, or null when it was bigger than the capture limit. */
  responseBody: Buffer | null;
  responseBytes: number;
  latencyMs: number;
  ttfbMs: number | null;
  aborted: boolean;
  tenant: string | null;
  upstreamError: string | null;
}

export interface RecordOptions {
  /** Store prompt and answer text. Off means hashes only. */
  storeText: boolean;
}

/** Why a request could not be served from a cache. Null means it could. */
function ineligibleReason(exchange: Exchange, endpoint: string, info: ResponseInfo | null, hasToolResult: boolean): string | null {
  if (exchange.upstreamError) return "upstream_error";
  if (exchange.aborted) return "aborted";
  if (exchange.status !== 200) return "error_status";
  if (endpoint === "other") return "other_endpoint";
  if (exchange.responseBody === null) return "too_large";
  if (!info) return "not_json";
  if (hasToolResult) return "tool_result";
  if (info.outcome !== "final") return info.outcome;
  if (!info.text.trim()) return "no_text";
  return null;
}

export function toRow(exchange: Exchange, options: RecordOptions): RequestRow {
  const endpoint = exchange.method === "POST" ? endpointOf(exchange.provider, exchange.path) : "other";
  let request: ReturnType<typeof parseRequest> | null = null;
  let body: Record<string, unknown> | null = null;
  let captureError: string | null = exchange.upstreamError;

  if (endpoint !== "other") {
    try {
      const parsed: unknown = JSON.parse(exchange.requestBody.toString("utf8"));
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
        request = parseRequest(endpoint, body);
      }
    } catch {
      captureError ??= "request_not_json";
    }
  }

  let info: ResponseInfo | null = null;
  if (request && exchange.responseBody && exchange.status === 200) {
    const streamed = exchange.responseContentType.includes("text/event-stream");
    try {
      info = parseResponse(endpoint, exchange.responseBody.toString("utf8"), streamed);
    } catch {
      captureError ??= "response_not_json";
    }
  }

  const reason = request ? ineligibleReason(exchange, endpoint, info, request.hasToolResult) : (exchange.upstreamError ? "upstream_error" : endpoint === "other" ? "other_endpoint" : "not_json");
  const usage = info?.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
  const model = request?.model ?? null;

  const partitionKey = request
    ? sha256([exchange.provider, endpoint, model ?? "", request.system, request.tools, exchange.tenant ?? ""].join("\n"))
    : null;

  return {
    ts: exchange.ts,
    provider: exchange.provider,
    endpoint,
    path: exchange.path.split("?")[0] ?? exchange.path,
    status: exchange.status,
    model,
    stream: request?.stream ? 1 : 0,
    latency_ms: Math.round(exchange.latencyMs),
    ttfb_ms: exchange.ttfbMs === null ? null : Math.round(exchange.ttfbMs),
    input_tokens: usage.input,
    output_tokens: usage.output,
    cache_read_tokens: usage.cacheRead,
    cache_write_tokens: usage.cacheWrite5m + usage.cacheWrite1h,
    cost_usd: info ? costUsd(model, usage, new Date(exchange.ts)) : null,
    stop_reason: info?.stopReason ?? null,
    eligible: reason === null ? 1 : 0,
    ineligible_reason: reason,
    // Tenant goes into the exact key too: one user's cached answer is never another user's hit.
    exact_key: body ? exactKey(exchange.provider, `${endpoint}\n${exchange.tenant ?? ""}`, body) : null,
    partition_key: partitionKey,
    context_key: request ? sha256(request.context) : null,
    norm_key: request?.userText ? sha256(normalizeText(request.userText)) : null,
    turns: request?.turns ?? 0,
    user_text: options.storeText ? (request?.userText ?? null) : null,
    output_hash: info?.text ? sha256(info.text) : null,
    output_text: options.storeText && info?.text ? info.text : null,
    tenant: exchange.tenant,
    bytes: exchange.responseBytes,
    aborted: exchange.aborted ? 1 : 0,
    capture_error: captureError,
  };
}

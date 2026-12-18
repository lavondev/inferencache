import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import { tenantOf } from "./keys.ts";
import type { Provider } from "./parse.ts";
import { toRow, type Exchange } from "./record.ts";
import { DASHBOARD_PATH, handleInternal, isInternalPath, isLocalHost } from "./dashboard.ts";
import type { Store } from "./store.ts";
import type { UsageOptions } from "./usage.ts";

export interface ProxyOptions {
  store: Store;
  anthropicUpstream?: string;
  openaiUpstream?: string;
  /** Store prompt and answer text locally. Default true; false keeps hashes only. */
  storeText?: boolean;
  /** Responses bigger than this are passed through but not analysed. */
  captureLimitBytes?: number;
  /** Request bodies bigger than this are rejected with 413 before contacting upstream. Default 16 MiB. */
  maxRequestBodyBytes?: number;
  /** Maximum time in ms to wait for upstream response headers. Default 5 minutes. */
  upstreamTimeoutMs?: number;
  /** Allow non-loopback Host headers on proxy routes. Default false (blocks DNS rebinding). */
  allowRemoteHost?: boolean;
  onRecordError?: (error: unknown) => void;
  /** Plan prices and log folders for the dashboard's Subscriptions view. */
  usage?: UsageOptions;
}

const DEFAULT_MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 5 * 60 * 1000;

// Headers that describe one hop, not the message, plus browser cookies and headers fetch sets itself.
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
  "accept-encoding",
  "expect",
  "cookie",
]);
// fetch decodes compressed bodies, so the length and encoding it was sent with no longer apply.
// Strip set-cookie and hop-by-hop headers to prevent localhost cookie tossing and header smuggling.
const STRIP_FROM_RESPONSE = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "upgrade",
  "set-cookie",
]);

class BodyTooLargeError extends Error {
  constructor() {
    super("Request body too large");
  }
}

interface Route {
  provider: Provider;
  /** Normalized path + query as the provider sees it, starting with /v1. */
  path: string;
  targetUrl: URL;
}

function parseUpstreamBase(raw: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ${label} URL`);
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password || !parsed.hostname) {
    throw new Error(`${label} must be an http:// or https:// URL without embedded credentials`);
  }
  return parsed;
}

function connectionHeaderNames(header: string | string[] | null | undefined): Set<string> {
  const names = new Set<string>();
  if (!header) return names;
  const raw = Array.isArray(header) ? header.join(",") : header;
  for (const part of raw.split(",")) {
    const token = part.trim().toLowerCase();
    if (token) names.add(token);
  }
  return names;
}

function route(url: string, anthropicBase: URL, openaiBase: URL): Route | null {
  if (/[\r\n\0]/.test(url)) return null;
  let provider: Provider;
  let rawPath: string;
  let upstreamBase: URL;

  if (url.startsWith("/openai/v1/") || url.startsWith("/openai/v1?")) {
    provider = "openai";
    rawPath = url.slice("/openai".length);
    upstreamBase = openaiBase;
  } else if (url.startsWith("/v1/")) {
    provider = "anthropic";
    rawPath = url;
    upstreamBase = anthropicBase;
  } else {
    return null;
  }

  if (rawPath.startsWith("//") || rawPath.includes("\\")) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawPath, "http://placeholder.invalid");
  } catch {
    return null;
  }
  // Reject dot-segments (including percent-encoded %2e%2e or %5c) and verify normalized path stays under /v1.
  if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)|%5c/i.test(rawPath.split("?")[0] ?? "")) return null;
  const validPrefix =
    provider === "openai"
      ? parsed.pathname === "/v1" || parsed.pathname.startsWith("/v1/")
      : parsed.pathname.startsWith("/v1/");
  if (!validPrefix) return null;

  const targetUrl = new URL(upstreamBase.href);
  const basePath = targetUrl.pathname.replace(/\/+$/, "");
  targetUrl.pathname = `${basePath}${parsed.pathname}`;
  targetUrl.search = parsed.search;

  return { provider, path: `${parsed.pathname}${parsed.search}`, targetUrl };
}

function forwardHeaders(req: IncomingMessage): Headers {
  const headers = new Headers();
  const extraHop = connectionHeaderNames(req.headers.connection);
  for (const [name, value] of Object.entries(req.headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || HOP_BY_HOP.has(lower) || extraHop.has(lower)) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const declared = req.headers["content-length"];
  if (declared !== undefined) {
    const length = Number(Array.isArray(declared) ? declared[0] : declared);
    if (Number.isFinite(length) && length > maxBytes) throw new BodyTooLargeError();
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.length;
    if (total > maxBytes) throw new BodyTooLargeError();
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": String(Buffer.byteLength(text)),
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  res.end(text);
}

export function createProxy(options: ProxyOptions): Server {
  const captureLimit = options.captureLimitBytes ?? 8 * 1024 * 1024;
  const maxRequestBodyBytes = options.maxRequestBodyBytes ?? DEFAULT_MAX_REQUEST_BODY_BYTES;
  const upstreamTimeoutMs = options.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
  const allowRemoteHost = options.allowRemoteHost ?? false;
  const storeText = options.storeText ?? true;
  const anthropicBase = parseUpstreamBase(options.anthropicUpstream ?? "https://api.anthropic.com", "anthropicUpstream");
  const openaiBase = parseUpstreamBase(options.openaiUpstream ?? "https://api.openai.com", "openaiUpstream");

  function record(exchange: Exchange): void {
    // Recording runs after the response is done and can never break the request it describes.
    setImmediate(() => {
      try {
        options.store.insert(toRow(exchange, { storeText }));
      } catch (error) {
        options.onRecordError?.(error);
      }
    });
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = req.url ?? "/";
    if (isInternalPath(url)) {
      return handleInternal(req, res, options.store, { proxy: true, storeText }, options.usage);
    }
    if (!allowRemoteHost && !isLocalHost(req.headers.host)) {
      return sendJson(res, 403, { error: "inferencache: proxy only accepts requests addressed to localhost or 127.0.0.1" });
    }
    // Someone opened the proxy's address in a browser: show them the dashboard.
    if (url === "/" && (req.method === "GET" || req.method === "HEAD")) {
      res.writeHead(302, { location: DASHBOARD_PATH, "content-length": "0", "cache-control": "no-store" });
      return void res.end();
    }

    const target = route(url, anthropicBase, openaiBase);
    if (!target) {
      return sendJson(res, 404, {
        error: "inferencache: unknown route. Anthropic goes to /v1/..., OpenAI to /openai/v1/...",
      });
    }

    const started = performance.now();
    const ts = Date.now();
    const method = req.method ?? "GET";
    let requestBody: Buffer;
    if (method === "GET" || method === "HEAD") {
      requestBody = Buffer.alloc(0);
    } else {
      try {
        requestBody = await readBody(req, maxRequestBodyBytes);
      } catch (error) {
        if (error instanceof BodyTooLargeError) {
          sendJson(
            res,
            413,
            { type: "error", error: { type: "invalid_request_error", message: "inferencache: request body exceeds maximum allowed size" } },
            { connection: "close" },
          );
          req.destroy();
          return;
        }
        throw error;
      }
    }

    const controller = new AbortController();
    let finished = false;
    let timedOut = false;
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, upstreamTimeoutMs);
    timeoutTimer.unref?.();
    res.on("close", () => {
      if (!finished) controller.abort();
    });

    const exchange: Exchange = {
      ts,
      provider: target.provider,
      path: target.path,
      method,
      requestBody,
      status: 0,
      responseContentType: "",
      responseBody: null,
      responseBytes: 0,
      latencyMs: 0,
      ttfbMs: null,
      aborted: false,
      tenant: tenantOf(req.headers),
      upstreamError: null,
    };

    let upstream: Response;
    try {
      upstream = await fetch(target.targetUrl, {
        method,
        headers: forwardHeaders(req),
        body: method === "GET" || method === "HEAD" ? null : requestBody,
        signal: controller.signal,
        redirect: "manual",
      });
    } catch {
      clearTimeout(timeoutTimer);
      exchange.aborted = controller.signal.aborted && !timedOut;
      exchange.upstreamError = timedOut ? "upstream_timeout" : controller.signal.aborted ? null : "upstream_unreachable";
      exchange.status = timedOut ? 504 : 502;
      exchange.latencyMs = performance.now() - started;
      record(exchange);
      if (!res.headersSent && !res.destroyed) {
        sendJson(res, timedOut ? 504 : 502, {
          type: "error",
          error: {
            type: "api_error",
            message: timedOut ? "inferencache: upstream request timed out" : "inferencache: upstream request failed",
          },
        });
      }
      return;
    }
    clearTimeout(timeoutTimer);

    exchange.status = upstream.status;
    exchange.responseContentType = upstream.headers.get("content-type") ?? "";
    const extraRespHop = connectionHeaderNames(upstream.headers.get("connection"));
    const headers: Record<string, string | string[]> = {};
    upstream.headers.forEach((value, name) => {
      const lower = name.toLowerCase();
      if (!STRIP_FROM_RESPONSE.has(lower) && !extraRespHop.has(lower)) headers[name] = value;
    });
    headers["x-content-type-options"] = "nosniff";
    res.writeHead(upstream.status, headers);
    res.flushHeaders();

    const captured: Buffer[] = [];
    let capturedBytes = 0;
    let overLimit = false;
    try {
      if (upstream.body) {
        for await (const chunk of upstream.body) {
          const buf = Buffer.from(chunk as Uint8Array);
          exchange.ttfbMs ??= performance.now() - started;
          exchange.responseBytes += buf.length;
          if (!overLimit) {
            if (capturedBytes + buf.length > captureLimit) overLimit = true;
            else {
              captured.push(buf);
              capturedBytes += buf.length;
            }
          }
          if (!res.write(buf)) await Promise.race([once(res, "drain"), once(res, "close")]);
          if (res.destroyed) throw new Error("client closed");
        }
      }
      finished = true;
      res.end();
    } catch {
      exchange.aborted = true;
      if (!res.destroyed) res.destroy();
    }

    exchange.latencyMs = performance.now() - started;
    exchange.responseBody = overLimit ? null : Buffer.concat(captured);
    record(exchange);
  }

  return createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: "inferencache: internal proxy error" });
      else res.destroy();
    });
  });
}

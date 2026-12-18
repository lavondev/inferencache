import { createHash, createHmac, timingSafeEqual } from "node:crypto";

// Signed-cookie session gate for /dashboard and its /_inferencache/ calls.
// Uses DASHBOARD_PASSWORD (already set on Vercel production). When DASHBOARD_PASSWORD is unset in
// production (or on any non-loopback host in dev), /dashboard and /_inferencache/* fail closed with 404.
// When unset on loopback in local dev, /dashboard stays open so `npm run dev` works without extra setup.

export const SESSION_COOKIE_NAME = "ic_dash_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const KEY_SALT = "inferencache-dashboard-session-v1";
const NO_STORE = { "cache-control": "no-store" };

const AUTH_RATE_WINDOW_MS = 15 * 60 * 1000;
const AUTH_MAX_FAILURES = 10;
const MAX_RATE_BUCKETS = 10_000;
const MAX_PASSWORD_CHARS = 1024;
const MAX_AUTH_HEADER_CHARS = 4096;

const authFailures = new Map<string, number[]>();

export type AuthMode =
  | { state: "required"; password: string }
  | { state: "locked" }
  | { state: "open" };

export function isLoopbackHost(host: string | null | undefined): boolean {
  if (!host) return false;
  const match = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i.exec(host.trim());
  if (!match) return false;
  if (match[1] !== undefined) {
    const port = Number(match[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

function getRequestHost(request: Request): string | null {
  const headerHost = request.headers.get("host")?.trim();
  if (headerHost) return headerHost;
  try {
    return new URL(request.url).host || null;
  } catch {
    return null;
  }
}

export function getAuthMode(hostOrRequest?: string | Request | null): AuthMode {
  const password = process.env.DASHBOARD_PASSWORD ?? "";
  if (password) return { state: "required", password };
  if (process.env.NODE_ENV === "production") return { state: "locked" };
  if (hostOrRequest !== undefined) {
    const host =
      typeof hostOrRequest === "string" || hostOrRequest === null
        ? hostOrRequest
        : getRequestHost(hostOrRequest);
    if (!isLoopbackHost(host)) return { state: "locked" };
  }
  return { state: "open" };
}

function deriveSigningKey(password: string): Buffer {
  return createHmac("sha256", KEY_SALT).update(password).digest();
}

export function verifyDashboardPassword(given: string, expected: string): boolean {
  if (!given || !expected || given.length > MAX_PASSWORD_CHARS) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

export function createSessionToken(password: string, nowMs = Date.now()): string {
  const expSec = Math.floor(nowMs / 1000) + SESSION_TTL_SECONDS;
  const sig = createHmac("sha256", deriveSigningKey(password)).update(String(expSec)).digest("hex");
  return `${expSec}.${sig}`;
}

export function verifySessionToken(token: string | undefined, password: string, nowMs = Date.now()): boolean {
  if (!token) return false;
  const match = /^(\d+)\.([0-9a-f]{64})$/.exec(token.trim());
  if (!match) return false;
  const expSec = Number(match[1]);
  if (!Number.isFinite(expSec) || expSec <= Math.floor(nowMs / 1000)) return false;

  const expectedHex = createHmac("sha256", deriveSigningKey(password)).update(match[1]).digest("hex");
  const givenBuf = Buffer.from(match[2], "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (givenBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(givenBuf, expectedBuf);
}

export function parseCookieValue(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export function isRequestAuthenticated(request: Request, password: string): boolean {
  const token = parseCookieValue(request.headers.get("cookie"), SESSION_COOKIE_NAME);
  return verifySessionToken(token, password);
}

function clientRateKey(request: Request): string {
  const raw =
    request.headers.get("x-vercel-forwarded-for") ??
    request.headers.get("x-forwarded-for") ??
    request.headers.get("x-real-ip");
  const first = raw?.split(",")[0]?.trim();
  return first ? first.slice(0, 128) : "local";
}

export function checkAuthRateLimit(request: Request, nowMs = Date.now()): { limited: boolean; retryAfterSec: number } {
  const key = clientRateKey(request);
  const existing = authFailures.get(key);
  if (!existing) return { limited: false, retryAfterSec: 0 };
  const cutoff = nowMs - AUTH_RATE_WINDOW_MS;
  const recent = existing.filter((ts) => ts > cutoff);
  if (recent.length === 0) {
    authFailures.delete(key);
    return { limited: false, retryAfterSec: 0 };
  }
  if (recent.length !== existing.length) authFailures.set(key, recent);
  if (recent.length >= AUTH_MAX_FAILURES) {
    const retryAfterSec = Math.max(1, Math.ceil((recent[0]! + AUTH_RATE_WINDOW_MS - nowMs) / 1000));
    return { limited: true, retryAfterSec };
  }
  return { limited: false, retryAfterSec: 0 };
}

export function recordAuthFailure(request: Request, nowMs = Date.now()): void {
  const key = clientRateKey(request);
  const cutoff = nowMs - AUTH_RATE_WINDOW_MS;
  if (!authFailures.has(key) && authFailures.size >= MAX_RATE_BUCKETS) {
    for (const [k, stamps] of authFailures) {
      if (stamps.every((ts) => ts <= cutoff)) authFailures.delete(k);
    }
    if (authFailures.size >= MAX_RATE_BUCKETS) {
      const oldest = authFailures.keys().next().value;
      if (oldest !== undefined) authFailures.delete(oldest);
    }
  }
  const existing = authFailures.get(key) ?? [];
  const recent = existing.filter((ts) => ts > cutoff);
  recent.push(nowMs);
  authFailures.delete(key);
  authFailures.set(key, recent);
}

export function clearAuthFailures(request: Request): void {
  authFailures.delete(clientRateKey(request));
}

export function resetAuthRateLimiter(): void {
  authFailures.clear();
}

export function isSameOriginMutation(request: Request): boolean {
  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }
  const origin = request.headers.get("origin")?.trim();
  if (!origin) return true;
  if (origin.toLowerCase() === "null") return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const expectedHost = (
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    getRequestHost(request) ||
    ""
  ).toLowerCase();
  return expectedHost.length > 0 && originHost === expectedHost;
}

export function isSecureRequest(request: Request): boolean {
  const host = getRequestHost(request);
  // In production on non-loopback hosts, always require Secure cookies regardless of spoofable proxy headers.
  if (process.env.NODE_ENV === "production" && !isLoopbackHost(host)) {
    return true;
  }
  const forwardedProto = request.headers.get("x-forwarded-proto");
  if (forwardedProto) return forwardedProto.split(",")[0]!.trim().toLowerCase() === "https";
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

export function buildSetSessionCookie(request: Request, password: string): string {
  const token = createSessionToken(password);
  const secure = isSecureRequest(request) ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secure}`;
}

export function buildClearSessionCookie(request: Request): string {
  const secure = isSecureRequest(request) ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

/**
 * Auth gate for HTML page GET /dashboard.
 * Redirects unauthenticated visitors to /dashboard/login instead of using HTTP Basic auth.
 */
export function dashboardPageAuth(request: Request): Response | null {
  const mode = getAuthMode(request);
  if (mode.state === "locked") {
    return new Response("Not found", { status: 404, headers: NO_STORE });
  }
  if (mode.state === "open") return null;
  if (isRequestAuthenticated(request, mode.password)) return null;

  const loginUrl = new URL("/dashboard/login", request.url);
  return new Response(null, {
    status: 303,
    headers: {
      location: loginUrl.pathname,
      ...NO_STORE,
    },
  });
}

/**
 * Auth gate for /_inferencache/* API & asset endpoints.
 * Accepts the signed session cookie (or HTTP Basic for scripted CLI/curl access).
 * Never emits WWW-Authenticate: Basic so browsers never pop up a native Basic Auth modal.
 */
export function dashboardApiAuth(request: Request): Response | null {
  const mode = getAuthMode(request);
  if (mode.state === "locked") {
    return Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }
  if (mode.state === "open") return null;
  if (isRequestAuthenticated(request, mode.password)) return null;

  const authHeader = request.headers.get("authorization");
  if (authHeader && /^Basic\s+/i.test(authHeader)) {
    const rate = checkAuthRateLimit(request);
    if (rate.limited) {
      return Response.json(
        { error: "Too many failed attempts. Please try again later." },
        { status: 429, headers: { "retry-after": String(rate.retryAfterSec), ...NO_STORE } },
      );
    }
    if (basicHeaderMatches(authHeader, mode.password)) {
      clearAuthFailures(request);
      return null;
    }
    recordAuthFailure(request);
  }

  return Response.json({ error: "Authentication required" }, { status: 401, headers: NO_STORE });
}

function basicHeaderMatches(header: string | null, password: string): boolean {
  if (!header || header.length > MAX_AUTH_HEADER_CHARS) return false;
  const match = /^Basic\s+(\S+)$/i.exec(header);
  if (!match) return false;
  let decoded: string;
  try {
    decoded = Buffer.from(match[1], "base64").toString("utf8");
  } catch {
    return false;
  }
  const colon = decoded.indexOf(":");
  const given = colon === -1 ? decoded : decoded.slice(colon + 1);
  return verifyDashboardPassword(given, password);
}

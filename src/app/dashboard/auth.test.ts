import { afterEach, describe, expect, it } from "vitest";
import {
  buildClearSessionCookie,
  buildSetSessionCookie,
  checkAuthRateLimit,
  createSessionToken,
  dashboardApiAuth,
  dashboardPageAuth,
  isLoopbackHost,
  isSameOriginMutation,
  recordAuthFailure,
  resetAuthRateLimiter,
  SESSION_COOKIE_NAME,
  verifyDashboardPassword,
  verifySessionToken,
} from "./auth";

const originalPassword = process.env.DASHBOARD_PASSWORD;
const originalNodeEnv = process.env.NODE_ENV;

afterEach(() => {
  if (originalPassword === undefined) delete process.env.DASHBOARD_PASSWORD;
  else process.env.DASHBOARD_PASSWORD = originalPassword;
  (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
  resetAuthRateLimiter();
});

describe("dashboard signed-cookie auth", () => {
  it("fails closed with 404 in production when DASHBOARD_PASSWORD is unset", () => {
    delete process.env.DASHBOARD_PASSWORD;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";

    const req = new Request("https://inferencache.com/dashboard");
    expect(dashboardPageAuth(req)?.status).toBe(404);
    expect(dashboardApiAuth(req)?.status).toBe(404);
  });

  it("allows open dev mode only on loopback hosts when DASHBOARD_PASSWORD is unset", () => {
    delete process.env.DASHBOARD_PASSWORD;
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";

    const localReq = new Request("http://127.0.0.1:3000/dashboard");
    expect(dashboardPageAuth(localReq)).toBeNull();
    expect(dashboardApiAuth(localReq)).toBeNull();

    const remoteReq = new Request("http://192.168.1.50:3000/dashboard");
    expect(dashboardPageAuth(remoteReq)?.status).toBe(404);
    expect(dashboardApiAuth(remoteReq)?.status).toBe(404);
  });

  it("redirects unauthenticated /dashboard requests to /dashboard/login even with stale Basic Auth", () => {
    process.env.DASHBOARD_PASSWORD = "correct-horse-battery";
    const basic = Buffer.from("user:correct-horse-battery").toString("base64");
    const req = new Request("https://inferencache.com/dashboard", {
      headers: { authorization: `Basic ${basic}` },
    });

    const res = dashboardPageAuth(req);
    expect(res?.status).toBe(303);
    expect(res?.headers.get("location")).toBe("/dashboard/login");
    expect(res?.headers.get("www-authenticate")).toBeNull();
  });

  it("returns 401 JSON without WWW-Authenticate on unauthenticated /_inferencache/* requests", () => {
    process.env.DASHBOARD_PASSWORD = "correct-horse-battery";
    const req = new Request("https://inferencache.com/_inferencache/data");

    const res = dashboardApiAuth(req);
    expect(res?.status).toBe(401);
    expect(res?.headers.get("www-authenticate")).toBeNull();
  });

  it("rate-limits repeated Basic Auth failures with 429 and Retry-After", () => {
    process.env.DASHBOARD_PASSWORD = "correct-horse-battery";
    const badBasic = Buffer.from("user:wrong-password").toString("base64");
    const makeReq = () =>
      new Request("https://inferencache.com/_inferencache/data", {
        headers: {
          authorization: `Basic ${badBasic}`,
          "x-forwarded-for": "203.0.113.10",
        },
      });

    for (let i = 0; i < 10; i++) {
      expect(dashboardApiAuth(makeReq())?.status).toBe(401);
    }
    const blocked = dashboardApiAuth(makeReq());
    expect(blocked?.status).toBe(429);
    expect(Number(blocked?.headers.get("retry-after"))).toBeGreaterThan(0);

    // A different IP is not blocked.
    const otherIp = new Request("https://inferencache.com/_inferencache/data", {
      headers: {
        authorization: `Basic ${badBasic}`,
        "x-forwarded-for": "203.0.113.11",
      },
    });
    expect(dashboardApiAuth(otherIp)?.status).toBe(401);
  });

  it("expires sliding-window rate-limit entries after the cooldown window", () => {
    const req = new Request("https://inferencache.com/dashboard/auth/login", {
      headers: { "x-forwarded-for": "203.0.113.20" },
    });
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 10; i++) recordAuthFailure(req, t0 + i * 1000);
    expect(checkAuthRateLimit(req, t0 + 10_000).limited).toBe(true);
    expect(checkAuthRateLimit(req, t0 + 16 * 60 * 1000).limited).toBe(false);
  });

  it("allows valid signed session cookies on /dashboard and /_inferencache/*", () => {
    process.env.DASHBOARD_PASSWORD = "correct-horse-battery";
    const token = createSessionToken("correct-horse-battery");
    const req = new Request("https://inferencache.com/dashboard", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });

    expect(dashboardPageAuth(req)).toBeNull();
    expect(dashboardApiAuth(req)).toBeNull();
  });

  it("rejects tampered, expired, and password-rotated session tokens", () => {
    const token = createSessionToken("old-password");
    expect(verifySessionToken(token, "old-password")).toBe(true);
    expect(verifySessionToken(token, "rotated-password")).toBe(false);
    const tamperedChar = token.endsWith("0") ? "1" : "0";
    expect(verifySessionToken(`${token.slice(0, -1)}${tamperedChar}`, "old-password")).toBe(false);

    const expired = createSessionToken("old-password", Date.now() - 8 * 24 * 60 * 60 * 1000);
    expect(verifySessionToken(expired, "old-password")).toBe(false);
  });

  it("sets HttpOnly SameSite=Lax Secure cookies over HTTPS and ignores spoofed http x-forwarded-proto in production", () => {
    const httpsReq = new Request("https://inferencache.com/dashboard/auth/login");
    const setCookie = buildSetSessionCookie(httpsReq, "secret");
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain("Secure");

    const clearCookie = buildClearSessionCookie(httpsReq);
    expect(clearCookie).toContain("Max-Age=0");
    expect(clearCookie).toContain("HttpOnly");
    expect(clearCookie).toContain("Secure");

    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    const spoofed = new Request("http://inferencache.com/dashboard/auth/login", {
      headers: { host: "inferencache.com", "x-forwarded-proto": "http" },
    });
    expect(buildSetSessionCookie(spoofed, "secret")).toContain("Secure");
    expect(buildClearSessionCookie(spoofed)).toContain("Secure");
  });

  it("enforces same-origin on login and logout mutations", () => {
    const sameOrigin = new Request("https://inferencache.com/dashboard/logout", {
      method: "POST",
      headers: { origin: "https://inferencache.com", "sec-fetch-site": "same-origin" },
    });
    expect(isSameOriginMutation(sameOrigin)).toBe(true);

    const crossSite = new Request("https://inferencache.com/dashboard/logout", {
      method: "POST",
      headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    });
    expect(isSameOriginMutation(crossSite)).toBe(false);

    const opaqueOrigin = new Request("https://inferencache.com/dashboard/logout", {
      method: "POST",
      headers: { origin: "null" },
    });
    expect(isSameOriginMutation(opaqueOrigin)).toBe(false);
  });

  it("validates loopback hosts strictly", () => {
    for (const h of ["localhost", "localhost:3000", "127.0.0.1:8787", "[::1]:3000"]) {
      expect(isLoopbackHost(h)).toBe(true);
    }
    for (const h of [null, "", "app.localhost:3000", "localhost.evil.example", "[::1]evil", "127.0.0.1:99999"]) {
      expect(isLoopbackHost(h)).toBe(false);
    }
  });

  it("verifies passwords with timing-safe equality", () => {
    expect(verifyDashboardPassword("abc123", "abc123")).toBe(true);
    expect(verifyDashboardPassword("abc124", "abc123")).toBe(false);
    expect(verifyDashboardPassword("", "abc123")).toBe(false);
  });
});

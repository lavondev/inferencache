import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dashboardData, parseRange, type ServedBy } from "./dashboard-data.ts";
import { classify, summarize } from "./report.ts";
import type { RequestRow } from "./store.ts";

export interface DashboardStore {
  readonly path: string;
  all(): RequestRow[];
}
import { parseAgentFlag } from "./cli-format.ts";
import { resumeBrief } from "./resume-brief.ts";
import { findSession, loadUsage, shortPath, TOOLS, type UsageOptions } from "./usage.ts";

// The proxy's own pages: the dashboard at /dashboard, and its data, logo and JSON report under /_inferencache/.
// Neither clashes with a forwarded path (/v1/... and /openai/v1/...). They answer only requests addressed to
// localhost, so a web page the user visits can't read the log through a rebound DNS name.

export const DASHBOARD_PATH = "/dashboard";

/** True for the paths this module answers rather than the provider. */
export function isInternalPath(url: string): boolean {
  return [DASHBOARD_PATH, "/_inferencache"].some((prefix) => url === prefix || url.startsWith(`${prefix}/`) || url.startsWith(`${prefix}?`));
}

function readDashboardAsset(relativePath: string): Buffer {
  return readFileSync(new URL(relativePath, import.meta.url));
}

/** The brand's typefaces, Latin subsets (SIL Open Font License), so the page loads nothing from the internet. */
export const FONT_NAMES = ["instrument-sans", "geist", "geist-mono"] as const;
const FONTS = new Map<string, Buffer>(FONT_NAMES.map((name) => [`/_inferencache/fonts/${name}.woff2`, readFileSync(new URL(`./assets/fonts/${name}.woff2`, import.meta.url))]));

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
};

const JSON_SECURITY_HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
};

/** True when the Host header names this machine: localhost, 127.0.0.1, or [::1] (with an optional valid port). */
export function isLocalHost(host: string | undefined): boolean {
  if (!host) return false;
  const match = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i.exec(host.trim());
  if (!match) return false;
  if (match[1] !== undefined) {
    const port = Number(match[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

function isCrossSiteFetch(req: IncomingMessage): boolean {
  const secFetchSite = req.headers["sec-fetch-site"];
  const site = (Array.isArray(secFetchSite) ? secFetchSite[0] : secFetchSite)?.trim().toLowerCase();
  if (site === "cross-site") return true;
  const originHeader = req.headers.origin;
  const origin = (Array.isArray(originHeader) ? originHeader[0] : originHeader)?.trim();
  if (!origin) return false;
  if (origin.toLowerCase() === "null") return true;
  try {
    return !isLocalHost(new URL(origin).host);
  } catch {
    return true;
  }
}

function send(res: ServerResponse, status: number, headers: Record<string, string>, body: Buffer | string, head: boolean): void {
  res.writeHead(status, { ...headers, "content-length": String(Buffer.byteLength(body)) });
  res.end(head ? undefined : body);
}

function sendJson(res: ServerResponse, status: number, body: unknown, head = false): void {
  send(res, status, JSON_SECURITY_HEADERS, JSON.stringify(body, null, 2), head);
}

/** One agent's own figures when the page is filtered to it. Anything else gets every agent. */
function agentOption(raw: string | null): Pick<UsageOptions, "agent"> {
  const agent = parseAgentFlag(raw ?? undefined);
  return agent === null || agent === "invalid" ? {} : { agent };
}

/**
 * Answers a request for which isInternalPath is true. `servedBy` lets the page say how to use what is serving it;
 * `usage` sets plan prices and log folders for the Subscriptions view.
 */
export function handleInternal(req: IncomingMessage, res: ServerResponse, store: DashboardStore, servedBy: ServedBy, usage: UsageOptions = {}): void {
  if (!isLocalHost(req.headers.host)) {
    return sendJson(res, 403, { error: "inferencache: these pages only answer at localhost or 127.0.0.1" });
  }
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") return sendJson(res, 405, { error: "inferencache: use GET" });
  const head = method === "HEAD";
  const { pathname, searchParams } = new URL(req.url ?? "/", "http://localhost");

  const isHtmlNav = pathname === DASHBOARD_PATH || pathname === `${DASHBOARD_PATH}/` || pathname === "/_inferencache" || pathname === "/_inferencache/";
  if (!isHtmlNav && isCrossSiteFetch(req)) {
    return sendJson(res, 403, { error: "inferencache: cross-site requests to local endpoints are blocked" }, head);
  }

  // The shadow recorder's data comes only from the proxy, which the CLI doesn't start until that feature ships.
  if (!servedBy.proxy && (pathname === "/_inferencache/data" || pathname === "/_inferencache/report")) {
    return sendJson(res, 404, { error: `inferencache: unknown page. The dashboard is at ${DASHBOARD_PATH}` }, head);
  }
  switch (pathname) {
    case DASHBOARD_PATH:
    case `${DASHBOARD_PATH}/`:
      return send(res, 200, PAGE_HEADERS, readDashboardAsset("./dashboard.html"), head);
    case "/_inferencache":
    case "/_inferencache/":
      // The dashboard's first address.
      res.writeHead(308, { location: DASHBOARD_PATH, "content-length": "0", "cache-control": "no-store" });
      return void res.end();
    case "/_inferencache/dashboard.css":
      return send(res, 200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }, readDashboardAsset("./assets/dashboard.css"), head);
    case "/_inferencache/dashboard.js":
      return send(res, 200, { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }, readDashboardAsset("./assets/dashboard.js"), head);
    case "/_inferencache/theme.js":
      return send(res, 200, { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }, readDashboardAsset("./assets/theme.js"), head);
    case "/_inferencache/logo.png":
      return send(res, 200, { "content-type": "image/png", "cache-control": "no-store", "x-content-type-options": "nosniff" }, readDashboardAsset("./assets/logo-mark.png"), head);
    case "/_inferencache/grain.png":
      return send(res, 200, { "content-type": "image/png", "cache-control": "max-age=86400", "x-content-type-options": "nosniff" }, readDashboardAsset("./assets/grain.png"), head);
    case "/_inferencache/data": {
      const servedFrom = { ...servedBy, proxyUrl: servedBy.proxy ? `http://localhost:${req.socket.localPort}` : null };
      return sendJson(res, 200, dashboardData(store.all(), shortPath(store.path), servedFrom, new Date(), parseRange(searchParams.get("range"))), head);
    }
    case "/_inferencache/report": {
      const allowText = servedBy.storeText !== false;
      return sendJson(res, 200, summarize(classify(store.all(), { allowText }), new Date(), undefined, { allowText }), head);
    }
    case "/_inferencache/usage":
      // Read from the Claude Code, Codex and Antigravity logs on this machine, not from the proxy's log. The page asks for
      // session titles and each agent's sessions; its JSON export uses the plain address, so the file it saves has no titles.
      return void loadUsage(parseRange(searchParams.get("range")), { ...usage, ...agentOption(searchParams.get("agent")), forPage: searchParams.get("page") === "1" }).then(
        (data) => sendJson(res, 200, data, head),
        () => sendJson(res, 500, { error: "inferencache: could not read local usage logs" }, head),
      );
    case "/_inferencache/brief": {
      // One session's resume brief, put together when the page asks to copy it.
      const tool = TOOLS.find((t) => t === searchParams.get("tool"));
      const session = searchParams.get("session");
      if (!tool || !session) return sendJson(res, 400, { error: "inferencache: name a tool and a session" }, head);
      return void findSession(tool, session, usage)
        .then(({ paths, title }) => (paths.length > 0 ? resumeBrief(tool, session, paths, { title }) : null))
        .then(
          (brief) => (brief === null ? sendJson(res, 404, { error: "inferencache: no messages found for this session" }, head) : sendJson(res, 200, { brief }, head)),
          () => sendJson(res, 500, { error: "inferencache: could not read this session's log" }, head),
        );
    }
    case "/_inferencache/health":
      return sendJson(res, 200, { ok: true, mode: "shadow", db: shortPath(store.path) }, head);
    default: {
      const font = FONTS.get(pathname);
      if (font) return send(res, 200, { "content-type": "font/woff2", "cache-control": "max-age=86400", "x-content-type-options": "nosniff" }, font, head);
      return sendJson(res, 404, { error: `inferencache: unknown page. The dashboard is at ${DASHBOARD_PATH}` }, head);
    }
  }
}

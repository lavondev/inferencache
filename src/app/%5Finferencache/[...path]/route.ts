import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { connection } from "next/server";
import { dashboardApiAuth } from "../../dashboard/auth";
import { localProxyUrl } from "../../dashboard/local-proxy";

// Answers the dashboard's calls under /_inferencache/ so the page at /dashboard works on the site as it does on the
// proxy by forwarding API calls to the configured local Inferencache proxy. Static assets come from the repository so
// the shell renders cleanly even before the proxy is up. (A folder named %5F... makes a URL segment starting with "_".)

const FORWARDED = new Set(["data", "report", "health", "usage"]);
const UPSTREAM_TIMEOUT_MS = 15_000;
const API_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
};

export async function GET(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  await connection();
  const denied = dashboardApiAuth(request);
  if (denied) return denied;
  if (!localProxyUrl) return Response.json({ error: "Not found" }, { status: 404, headers: API_HEADERS });

  const name = (await params).path.join("/");
  if (name === "dashboard.css") {
    const css = await readFile(join(process.cwd(), "packages/cache/src/assets/dashboard.css"));
    return new Response(css, {
      headers: {
        "content-type": "text/css; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }
  if (name === "dashboard.js") {
    const js = await readFile(join(process.cwd(), "packages/cache/src/assets/dashboard.js"));
    return new Response(js, {
      headers: {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }
  if (name === "theme.js") {
    const js = await readFile(join(process.cwd(), "packages/cache/src/assets/theme.js"));
    return new Response(js, {
      headers: {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }
  if (name === "logo.png") {
    const logo = await readFile(join(process.cwd(), "packages/cache/src/assets/logo-mark.png"));
    return new Response(logo, {
      headers: {
        "content-type": "image/png",
        "cache-control": "max-age=86400",
        "x-content-type-options": "nosniff",
      },
    });
  }
  if (name === "grain.png") {
    const grain = await readFile(join(process.cwd(), "packages/cache/src/assets/grain.png"));
    return new Response(grain, {
      headers: {
        "content-type": "image/png",
        "cache-control": "max-age=86400",
        "x-content-type-options": "nosniff",
      },
    });
  }
  // The dashboard's typefaces, bundled with the proxy (packages/cache/src/assets/fonts).
  const font = /^fonts\/(instrument-sans|geist|geist-mono)\.woff2$/.exec(name);
  if (font) {
    const file = await readFile(join(process.cwd(), `packages/cache/src/assets/fonts/${font[1]}.woff2`));
    return new Response(file, {
      headers: {
        "content-type": "font/woff2",
        "cache-control": "max-age=86400",
        "x-content-type-options": "nosniff",
      },
    });
  }
  if (!FORWARDED.has(name)) return Response.json({ error: "Not found" }, { status: 404, headers: API_HEADERS });

  // Only the period the dashboard asks for is passed on.
  const range = name === "data" || name === "usage" ? new URL(request.url).searchParams.get("range") : null;
  const query = range === null ? "" : `?${new URLSearchParams({ range })}`;
  let upstream: Response;
  try {
    upstream = await fetch(`${localProxyUrl}/_inferencache/${name}${query}`, {
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    return Response.json({ error: "inferencache: local proxy is unavailable" }, { status: 502, headers: API_HEADERS });
  }
  if (upstream.status >= 300 && upstream.status < 400) {
    return Response.json({ error: "inferencache: unexpected proxy redirect" }, { status: 502, headers: API_HEADERS });
  }
  const contentType = upstream.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) {
    return Response.json({ error: "inferencache: unexpected proxy response" }, { status: 502, headers: API_HEADERS });
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: { "content-type": "application/json; charset=utf-8", ...API_HEADERS },
  });
}

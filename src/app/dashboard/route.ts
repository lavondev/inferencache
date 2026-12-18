import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { connection } from "next/server";
import { dashboardPageAuth, getAuthMode } from "./auth";
import { localProxyUrl } from "./local-proxy";

// The Inferencache proxy's dashboard, shown on the site. The page is the proxy's own
// (packages/cache/src/dashboard.html); its data, logo, assets, and report come from the local proxy
// through ../%5Finferencache/[...path]/route.ts. Answers 404 where there is no configured proxy.

const NO_STORE = { "cache-control": "no-store" };

const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
};

const TOP_RIGHT_SLOT = "<!--top-right-slot-->";
const SIGN_OUT_CONTROL =
  '<form method="post" action="/dashboard/logout" class="sign-out-form"><button class="pill-btn" id="sign-out-btn" type="submit">Sign out</button></form>';

export async function GET(request: Request) {
  // Decided per request, never at build time: the session can change while the site runs.
  await connection();
  const denied = dashboardPageAuth(request);
  if (denied) return denied;
  if (!localProxyUrl) return new Response("Not found", { status: 404, headers: NO_STORE });

  let html = await readFile(join(process.cwd(), "packages/cache/src/dashboard.html"), "utf8");
  if (getAuthMode(request).state === "required") {
    html = html.replace(TOP_RIGHT_SLOT, SIGN_OUT_CONTROL);
  }
  return new Response(html, { headers: HEADERS });
}

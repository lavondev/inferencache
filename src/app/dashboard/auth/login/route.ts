import { connection } from "next/server";
import {
  buildSetSessionCookie,
  checkAuthRateLimit,
  clearAuthFailures,
  getAuthMode,
  isSameOriginMutation,
  recordAuthFailure,
  verifyDashboardPassword,
} from "../../auth";

const NO_STORE = { "cache-control": "no-store" };
const MAX_LOGIN_BODY_BYTES = 8 * 1024;

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const parsed = Number(declared);
    if (Number.isFinite(parsed) && parsed > maxBytes) return null;
  }
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

export async function POST(request: Request) {
  await connection();
  const mode = getAuthMode(request);

  if (mode.state === "locked") {
    return Response.json({ error: "Dashboard is not enabled." }, { status: 404, headers: NO_STORE });
  }

  const contentType = request.headers.get("content-type") ?? "";
  const wantsJson =
    contentType.includes("application/json") ||
    (request.headers.get("accept") ?? "").includes("application/json");

  if (!isSameOriginMutation(request)) {
    return Response.json({ error: "Cross-origin sign-in requests are not allowed." }, { status: 403, headers: NO_STORE });
  }

  if (mode.state === "open") {
    if (wantsJson) return Response.json({ ok: true }, { headers: NO_STORE });
    return new Response(null, { status: 303, headers: { location: "/dashboard", ...NO_STORE } });
  }

  const rate = checkAuthRateLimit(request);
  if (rate.limited) {
    if (wantsJson) {
      return Response.json(
        { error: "Too many failed attempts. Please wait a few minutes and try again." },
        { status: 429, headers: { "retry-after": String(rate.retryAfterSec), ...NO_STORE } },
      );
    }
    return new Response(null, {
      status: 303,
      headers: {
        location: "/dashboard/login?error=rate_limited",
        "retry-after": String(rate.retryAfterSec),
        ...NO_STORE,
      },
    });
  }

  const rawBody = await readBoundedText(request, MAX_LOGIN_BODY_BYTES);
  if (rawBody === null) {
    return Response.json({ error: "Request body too large." }, { status: 413, headers: NO_STORE });
  }

  let givenPassword = "";
  try {
    if (contentType.includes("application/json")) {
      const body = JSON.parse(rawBody) as { password?: unknown };
      if (typeof body?.password === "string") givenPassword = body.password;
    } else if (contentType.includes("multipart/form-data")) {
      const form = await new Request(request.url, {
        method: "POST",
        headers: { "content-type": contentType },
        body: rawBody,
      }).formData();
      const raw = form.get("password");
      if (typeof raw === "string") givenPassword = raw;
    } else {
      const params = new URLSearchParams(rawBody);
      givenPassword = params.get("password") ?? "";
    }
  } catch {
    givenPassword = "";
  }

  if (!verifyDashboardPassword(givenPassword, mode.password)) {
    recordAuthFailure(request);
    if (wantsJson) {
      return Response.json(
        { error: "Incorrect password. Please try again." },
        { status: 401, headers: NO_STORE },
      );
    }
    return new Response(null, {
      status: 303,
      headers: { location: "/dashboard/login?error=1", ...NO_STORE },
    });
  }

  clearAuthFailures(request);
  const setCookie = buildSetSessionCookie(request, mode.password);
  if (wantsJson) {
    return Response.json(
      { ok: true },
      { headers: { "set-cookie": setCookie, ...NO_STORE } },
    );
  }
  return new Response(null, {
    status: 303,
    headers: {
      location: "/dashboard",
      "set-cookie": setCookie,
      ...NO_STORE,
    },
  });
}

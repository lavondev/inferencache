import { connection } from "next/server";
import { buildClearSessionCookie, isSameOriginMutation } from "../auth";

const NO_STORE = { "cache-control": "no-store" };

export async function POST(request: Request) {
  await connection();
  if (!isSameOriginMutation(request)) {
    return Response.json({ error: "Cross-origin sign-out requests are not allowed." }, { status: 403, headers: NO_STORE });
  }
  const clearCookie = buildClearSessionCookie(request);
  return new Response(null, {
    status: 303,
    headers: {
      location: "/dashboard/login?signed_out=1",
      "set-cookie": clearCookie,
      ...NO_STORE,
    },
  });
}

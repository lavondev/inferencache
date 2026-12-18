import { createHash } from "node:crypto";

// Fields that change how a response is delivered or billed, not what it says. Two requests that differ
// only in these would get the same answer, so the exact key ignores them.
const DELIVERY_FIELDS = new Set(["stream", "stream_options", "metadata", "user", "store", "service_tier"]);

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

const MAX_SORT_DEPTH = 64;

/** JSON with object keys sorted at every level, so key order never changes a hash. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value, 0));
}

function sortKeys(value: unknown, depth: number): unknown {
  if (depth >= MAX_SORT_DEPTH) return value;
  if (Array.isArray(value)) return value.map((item) => sortKeys(item, depth + 1));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key], depth + 1);
    }
    return out;
  }
  return value;
}

/** Hash of the request body without delivery-only fields. Same key means a byte-for-byte repeat of the question. */
export function exactKey(provider: string, path: string, body: Record<string, unknown>): string {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) if (!DELIVERY_FIELDS.has(key)) kept[key] = value;
  return sha256(`${provider}\n${path}\n${canonicalJson(kept)}`);
}

/** Lowercase, drop punctuation, collapse whitespace. Catches repeats that differ only in case or spacing. */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Who sent the request, as a hash of their credential. The credential itself is never stored. */
export function tenantOf(headers: Record<string, string | string[] | undefined>): string | null {
  const raw = headers["x-api-key"] ?? headers["authorization"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return null;
  return sha256(value.replace(/^Bearer\s+/i, "")).slice(0, 16);
}

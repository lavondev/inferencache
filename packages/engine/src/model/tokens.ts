import type { CacheTtl, Modality, TokenClass, TokenCount } from "./types";

const keyCache = new Map<string, string>();

/** A stable string for a token class, used as a map key and in price lookups. Cached, since it runs for every token of every row. */
export function classKey(c: TokenClass): string {
  // Index by a cheap composite without building the full key each time.
  const short = c.direction[0]! + c.modality[0]! + c.cache[0]! + (c.cacheTtl ?? "-");
  let key = keyCache.get(short);
  if (key === undefined) {
    key = `${c.direction}:${c.modality}:${c.cache}:${c.cacheTtl ?? "-"}`;
    keyCache.set(short, key);
  }
  return key;
}

export function parseClassKey(key: string): TokenClass {
  const [direction, modality, cache, ttl] = key.split(":");
  return {
    direction: direction as TokenClass["direction"],
    modality: modality as Modality,
    cache: cache as TokenClass["cache"],
    cacheTtl: ttl === "-" || ttl === undefined ? null : (ttl as CacheTtl),
  };
}

export const cls = {
  input: (modality: Modality = "text"): TokenClass => ({ direction: "input", modality, cache: "none", cacheTtl: null }),
  read: (modality: Modality = "text"): TokenClass => ({ direction: "input", modality, cache: "read", cacheTtl: null }),
  write: (ttl: CacheTtl | null, modality: Modality = "text"): TokenClass => ({
    direction: "input",
    modality,
    cache: "write",
    cacheTtl: ttl,
  }),
  output: (modality: Modality = "text"): TokenClass => ({ direction: "output", modality, cache: "none", cacheTtl: null }),
};

export function count(c: TokenClass, n: number): TokenCount {
  return { ...c, count: n };
}

/** Adds counts by class. Classes with a zero total are kept, so joins can see an explicit 0. */
export function addTokens(into: Map<string, number>, tokens: readonly TokenCount[], scale = 1): void {
  for (const t of tokens) {
    const key = classKey(t);
    into.set(key, (into.get(key) ?? 0) + t.count * scale);
  }
}

export function tokensFromMap(map: ReadonlyMap<string, number>): TokenCount[] {
  return [...map.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, n]) => ({ ...parseClassKey(key), count: n }));
}

export function totalTokens(tokens: readonly TokenCount[]): number {
  let sum = 0;
  for (const t of tokens) sum += t.count;
  return sum;
}

export function inputTokens(tokens: readonly TokenCount[]): number {
  let sum = 0;
  for (const t of tokens) if (t.direction === "input") sum += t.count;
  return sum;
}

export function outputTokens(tokens: readonly TokenCount[]): number {
  let sum = 0;
  for (const t of tokens) if (t.direction === "output") sum += t.count;
  return sum;
}

export function cacheReadTokens(tokens: readonly TokenCount[]): number {
  let sum = 0;
  for (const t of tokens) if (t.direction === "input" && t.cache === "read") sum += t.count;
  return sum;
}

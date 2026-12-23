// What a session's cost is made of. No imports from Node here: the dashboard bundles this file too.

/** cacheRead: context read again. cacheWrite: context stored for next time. input: new text. output: the agent's reply. */
export type SpendKind = "cacheRead" | "cacheWrite" | "input" | "output";
export const SPEND_KINDS: readonly SpendKind[] = ["cacheRead", "cacheWrite", "input", "output"];
export type SpendByKind = Record<SpendKind, number>;

export interface SessionSpend {
  /** Dollars at API list prices, each turn at its own model's. Adds up to the session's valueUsd. Null when no turn had a price. */
  usd: SpendByKind | null;
  /** Adds up to the session's tokens. */
  tokens: SpendByKind;
  /** Tokens on models with no list price, which `usd` leaves out. */
  unpricedTokens: number;
}

export const noSpend = (): SpendByKind => ({ cacheRead: 0, cacheWrite: 0, input: 0, output: 0 });

export function addSpend(to: SpendByKind, from: SpendByKind): void {
  for (const kind of SPEND_KINDS) to[kind] += from[kind];
}

export interface SpendPart {
  kind: SpendKind;
  value: number;
  /** `value` for display. In dollars, rounded so that the parts shown add up to the total shown, to the cent. */
  shown: number;
}

/** The kinds a session used, in a fixed order. */
export function spendParts(by: SpendByKind, unit: "usd" | "tokens"): SpendPart[] {
  const parts = SPEND_KINDS.filter((kind) => by[kind] > 0).map((kind): SpendPart => ({ kind, value: by[kind], shown: by[kind] }));
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  if (unit === "tokens" || total < 0.01) return parts;
  // Rounded one by one, the parts can miss the total by a cent or two. Those cents go to the parts closest to earning them.
  let left = Math.round(Number(total.toFixed(2)) * 100);
  for (const p of parts) {
    p.shown = Math.floor(p.value * 100);
    left -= p.shown;
  }
  const byRemainder = [...parts].sort((a, b) => b.value * 100 - b.shown - (a.value * 100 - a.shown));
  for (const p of byRemainder.slice(0, Math.max(0, left))) p.shown++;
  for (const p of parts) p.shown /= 100;
  return parts;
}

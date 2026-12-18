// Fixes as slice transforms (section 6). Each moves tokens between slices; none creates or
// destroys tokens. A model change records its tokenizer factor on the slice instead of
// changing counts, so "fixes never create tokens except through a declared factor" can be
// checked by summing counts.

import { cls } from "../model/tokens";
import type { ServiceTier, TokenClass, TokenCount } from "../model/types";
import type { Pricer } from "../pricing/pricer";
import { type CostState, type Slice, sliceDims } from "./slices";

export type Scenario = "low" | "high";
export type Fix = (state: CostState, scenario: Scenario) => CostState;

const scaleTokens = (tokens: readonly TokenCount[], f: number): TokenCount[] => tokens.map((t) => ({ ...t, count: t.count * f }));

/** True when every class with tokens in the slice has a price under the given changes. */
function priceable(pricer: Pricer, s: Slice): boolean {
  const d = sliceDims(s);
  return s.tokens.every((t) => t.count === 0 || pricer.unit(d, t).ok);
}

/** Moves a share of matching slices to another service tier (batch pricing). */
export function moveTier(
  pricer: Pricer,
  state: CostState,
  match: (s: Slice) => boolean,
  to: ServiceTier,
  share: number,
): CostState {
  const out: CostState = [];
  for (const s of state) {
    if (!match(s) || share <= 0) {
      out.push(s);
      continue;
    }
    const moved: Slice = { ...s, serviceTier: to, tokens: scaleTokens(s.tokens, share) };
    if (!priceable(pricer, moved)) {
      out.push(s);
      continue;
    }
    if (share < 1) out.push({ ...s, tokens: scaleTokens(s.tokens, 1 - share) });
    out.push(moved);
  }
  return out;
}

/** Moves a share of matching slices to another model, recording the tokenizer factor. */
export function moveModel(
  pricer: Pricer,
  state: CostState,
  match: (s: Slice) => boolean,
  to: string,
  share: number,
  tokenFactor: number,
): CostState {
  const out: CostState = [];
  for (const s of state) {
    if (!match(s) || share <= 0) {
      out.push(s);
      continue;
    }
    const moved: Slice = { ...s, model: to, tokens: scaleTokens(s.tokens, share), tokenFactor: s.tokenFactor * tokenFactor };
    if (!priceable(pricer, moved)) {
      out.push(s);
      continue;
    }
    if (share < 1) out.push({ ...s, tokens: scaleTokens(s.tokens, 1 - share) });
    out.push(moved);
  }
  return out;
}

const isText = (t: TokenClass) => t.modality === "text" && t.direction === "input";

/**
 * Raises the cache-read share of text input to a target. Tokens move from uncached input;
 * `writeShare` of them must be written to the cache before they're read. Where the provider
 * charges for writes (Anthropic, 5-minute writes), they move to the write class; otherwise
 * they stay at the uncached price, which is the cautious reading.
 */
export function raiseCacheShare(
  pricer: Pricer,
  state: CostState,
  match: (s: Slice) => boolean,
  targetShare: number,
  writeShare: number,
): CostState {
  return state.map((s) => {
    if (!match(s)) return s;
    let uncached = 0;
    let read = 0;
    let input = 0;
    for (const t of s.tokens) {
      if (!isText(t)) continue;
      input += t.count;
      if (t.cache === "none") uncached += t.count;
      if (t.cache === "read") read += t.count;
    }
    const moved = Math.min(uncached, Math.max(0, targetShare * input - read));
    if (moved <= 0) return s;
    const d = sliceDims(s);
    if (!pricer.unit(d, cls.read()).ok) return s;
    const writesPriced = s.provider === "anthropic" && pricer.unit(d, cls.write("5m")).ok;
    const writes = writesPriced ? moved * writeShare : 0;
    const reads = writesPriced ? moved - writes : moved * (1 - writeShare);
    const stayUncached = uncached - moved + (writesPriced ? 0 : moved * writeShare);

    const tokens: TokenCount[] = s.tokens.filter((t) => !(isText(t) && (t.cache === "none" || t.cache === "read" || (t.cache === "write" && t.cacheTtl === "5m"))));
    const prevWrite = s.tokens.find((t) => isText(t) && t.cache === "write" && t.cacheTtl === "5m")?.count ?? 0;
    tokens.push({ ...cls.input(), count: stayUncached });
    tokens.push({ ...cls.read(), count: read + reads });
    if (writesPriced || prevWrite > 0) tokens.push({ ...cls.write("5m"), count: prevWrite + writes });
    return { ...s, tokens };
  });
}

// Ways to decide whether a cached answer can be served, and the two evaluation setups the published numbers use.
import { Index, MetricKind, ScalarKind } from "usearch";
import { normalQuantile, rng, wilson } from "./stats.ts";

/** A labelled pair: `a` is cached, `b` arrives. `duplicate` says whether `a`'s answer is right for `b`. */
export interface ScoredPair {
  similarity: number;
  duplicate: boolean;
  /** Verifier score (0..1), when a verifier was run. */
  verifier?: number;
}

export interface PairwiseResult {
  threshold: number;
  verifierThreshold: number | null;
  pairs: number;
  hits: number;
  wrongHits: number;
  /** hits / pairs */
  hitRate: number;
  /** wrong hits / hits: the audit's "wrong answers among hits" */
  wrongAmongHits: number;
  /** correct hits / true duplicates: the audit's "duplicates caught" */
  duplicatesCaught: number;
  wrongAmongHitsCi: [number, number];
}

/**
 * The audit's Stage 0 setup: each pair is one cache lookup with one candidate; similarity at or above the threshold
 * is a hit, and a hit on a non-duplicate is wrong. With a verifier threshold, a hit also needs the verifier's yes.
 */
export function evaluatePairs(pairs: ScoredPair[], threshold: number, verifierThreshold: number | null = null): PairwiseResult {
  let hits = 0;
  let wrong = 0;
  let duplicates = 0;
  let caught = 0;
  for (const p of pairs) {
    if (p.duplicate) duplicates++;
    const hit = p.similarity >= threshold && (verifierThreshold === null || (p.verifier ?? 0) >= verifierThreshold);
    if (!hit) continue;
    hits++;
    if (p.duplicate) caught++;
    else wrong++;
  }
  return {
    threshold,
    verifierThreshold,
    pairs: pairs.length,
    hits,
    wrongHits: wrong,
    hitRate: hits / Math.max(1, pairs.length),
    wrongAmongHits: wrong / Math.max(1, hits),
    duplicatesCaught: caught / Math.max(1, duplicates),
    wrongAmongHitsCi: wilson(wrong, hits),
  };
}

export interface StreamResult {
  threshold: number;
  requests: number;
  hits: number;
  wrongHits: number;
  /** hits / requests: vCache's "cache hit rate" */
  hitRate: number;
  /** wrong hits / requests: vCache's "error rate" (a share of all requests, not of hits) */
  errorRate: number;
  errorRateCi: [number, number];
  cacheSize: number;
  /** Every 100th lookup is repeated with exact search; this is the share where both found the same nearest prompt. */
  indexRecall: { checked: number; agreed: number };
}

/**
 * vCache's global static threshold baseline (GPTCache-style), replayed over a stream in dataset order: each request
 * looks up its nearest cached prompt; at or above the threshold it is a hit (wrong if the classes differ); otherwise
 * it is a miss and the prompt joins the cache. Nearest neighbours come from a USearch HNSW index searched very
 * widely; tests check it against exact search, since a missed neighbour would change the result.
 */
export function replayStaticThreshold(
  stream: { classes: number[]; embeddings: Float32Array; dimensions: number },
  thresholds: number[],
  limit = stream.classes.length,
): StreamResult[] {
  return thresholds.map((threshold) => replayOne(stream, threshold, limit));
}

function replayOne(stream: { classes: number[]; embeddings: Float32Array; dimensions: number }, threshold: number, limit: number): StreamResult {
  const d = stream.dimensions;
  const index = new Index({ dimensions: d, metric: MetricKind.Cos, quantization: ScalarKind.F32, connectivity: 32, expansion_add: 256, expansion_search: 512, multi: false });
  const cachedClass: number[] = [];
  const cachedRow: number[] = [];
  let hits = 0;
  let wrong = 0;
  let checked = 0;
  let agreed = 0;
  for (let i = 0; i < limit; i++) {
    const v = stream.embeddings.subarray(i * d, (i + 1) * d);
    let served = false;
    if (cachedClass.length > 0) {
      const m = index.search(v, 1, 1);
      if (i % 500 === 0) {
        checked++;
        if (exactNearest(v, stream.embeddings, cachedRow, d) === Number(m.keys[0]!)) agreed++;
      }
      // USearch's cosine distance is 1 - cosine similarity.
      const similarity = 1 - m.distances[0]!;
      if (similarity >= threshold) {
        served = true;
        hits++;
        if (cachedClass[Number(m.keys[0]!)] !== stream.classes[i]) wrong++;
      }
    }
    if (!served) {
      index.add(BigInt(cachedClass.length), v);
      cachedClass.push(stream.classes[i]!);
      cachedRow.push(i);
    }
  }
  return {
    threshold,
    requests: limit,
    hits,
    wrongHits: wrong,
    hitRate: hits / limit,
    errorRate: wrong / limit,
    errorRateCi: wilson(wrong, limit),
    cacheSize: cachedClass.length,
    indexRecall: { checked, agreed },
  };
}

/** Position in the cache of the most cosine-similar cached row, by brute force. */
function exactNearest(v: Float32Array, all: Float32Array, rows: number[], d: number): number {
  let vn = 0;
  for (let k = 0; k < d; k++) vn += v[k]! * v[k]!;
  let best = -Infinity;
  let bestPos = -1;
  for (let pos = 0; pos < rows.length; pos++) {
    const base = rows[pos]! * d;
    let dotp = 0;
    let n = 0;
    for (let k = 0; k < d; k++) {
      const x = all[base + k]!;
      dotp += v[k]! * x;
      n += x * x;
    }
    const cos = dotp / Math.sqrt(vn * n);
    if (cos > best) {
      best = cos;
      bestPos = pos;
    }
  }
  return bestPos;
}

export interface BudgetResult {
  /** Lowest threshold whose hits stay within the budget; null when no threshold does. */
  threshold: number | null;
  duplicatesCaught: number;
  wrongAmongHits: number;
  hitRate: number;
}

/**
 * The most duplicates a single threshold can catch while wrong answers stay at or under `budget` of its hits.
 * This is how embedding models are compared fairly: each at its own best threshold, at the same error level.
 */
export function bestAtWrongBudget(pairs: ScoredPair[], budget: number): BudgetResult {
  const sorted = [...pairs].sort((a, b) => b.similarity - a.similarity);
  const duplicates = pairs.filter((p) => p.duplicate).length;
  let best: BudgetResult = { threshold: null, duplicatesCaught: 0, wrongAmongHits: 0, hitRate: 0 };
  let hits = 0;
  let wrong = 0;
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i]!;
    hits++;
    if (!p.duplicate) wrong++;
    // Only a cut between distinct similarity values is a real threshold.
    if (i + 1 < sorted.length && sorted[i + 1]!.similarity === p.similarity) continue;
    const caught = (hits - wrong) / Math.max(1, duplicates);
    if (wrong / hits <= budget && caught > best.duplicatesCaught) {
      best = { threshold: p.similarity, duplicatesCaught: caught, wrongAmongHits: wrong / hits, hitRate: hits / pairs.length };
    }
  }
  return best;
}

export interface SigmoidFit {
  valid: boolean;
  /** Estimated 50% decision threshold t_hat = -beta0 / beta1. */
  tHat: number;
  /** Estimated steepness gamma_hat = beta1 (> 0). */
  gammaHat: number;
  /** Asymptotic standard error of t_hat via the Delta method on the inverse Fisher information. */
  seT: number;
}

const EPSILON_GRID: ReadonlyArray<readonly [number, number]> = [
  0.001, 0.002, 0.005, 0.01, 0.015, 0.02, 0.03, 0.04, 0.05, 0.075, 0.1, 0.125, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5,
].map((eps) => [eps, normalQuantile(1 - eps)] as const);

function sigmoid(z: number): number {
  if (z >= 0) {
    const e = Math.exp(-z);
    return 1 / (1 + e);
  }
  const e = Math.exp(z);
  return e / (1 + e);
}

/**
 * Clean-room implementation of vCache's per-entry logistic model (arXiv 2502.03771v4, Eq. 9–10 & Appendix C):
 * fits P(c = 1 | s) = sigmoid(gamma * (s - t)) via regularized Newton-Raphson MLE on centered similarities with
 * synthetic boundary anchors (0, 0) and (1, 1), then computes SE(t_hat) using the Delta method.
 * Regularizing only the centered slope avoids both intercept bias and Hauck-Donner variance blow-up under separation.
 */
export function fitEntrySigmoid(observations: ReadonlyArray<readonly [number, 0 | 1]>, regSlope = 5e-4): SigmoidFit {
  if (observations.length === 0) return { valid: false, tHat: 1, gammaHat: 1, seT: Infinity };

  // Include boundary anchors (0 -> wrong, 1 -> right) so MLE stays finite under complete separation.
  const n = observations.length + 2;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  xs[0] = 0;
  ys[0] = 0;
  xs[1] = 1;
  ys[1] = 1;
  let sumX = 1;
  for (let i = 0; i < observations.length; i++) {
    const x = observations[i]![0];
    xs[i + 2] = x;
    ys[i + 2] = observations[i]![1];
    sumX += x;
  }
  const meanX = sumX / n;
  const xc = new Float64Array(n);
  for (let i = 0; i < n; i++) xc[i] = xs[i]! - meanX;

  const regIntercept = 1e-6;
  let a0 = 0;
  let a1 = 10;

  for (let iter = 0; iter < 30; iter++) {
    let g0 = -regIntercept * a0;
    let g1 = -regSlope * a1;
    let h00 = regIntercept;
    let h01 = 0;
    let h11 = regSlope;
    for (let i = 0; i < n; i++) {
      const x = xc[i]!;
      const p = sigmoid(a0 + a1 * x);
      const r = ys[i]! - p;
      const w = Math.max(1e-9, p * (1 - p));
      g0 += r;
      g1 += r * x;
      h00 += w;
      h01 += w * x;
      h11 += w * x * x;
    }
    const det = h00 * h11 - h01 * h01;
    if (!Number.isFinite(det) || det <= 1e-12) return { valid: false, tHat: 1, gammaHat: 1, seT: Infinity };
    const step0 = (h11 * g0 - h01 * g1) / det;
    const step1 = (-h01 * g0 + h00 * g1) / det;
    const scale = Math.min(1, 5 / Math.max(1e-12, Math.hypot(step0, step1)));
    a0 += scale * step0;
    a1 += scale * step1;
    if (Math.hypot(scale * step0, scale * step1) < 1e-7) break;
  }

  if (!Number.isFinite(a0) || !Number.isFinite(a1) || a1 <= 0.5) {
    return { valid: false, tHat: 1, gammaHat: 1, seT: Infinity };
  }

  // Recompute observed Fisher information at the converged MLE for Delta-method SE(t_hat).
  let h00 = regIntercept;
  let h01 = 0;
  let h11 = regSlope;
  for (let i = 0; i < n; i++) {
    const x = xc[i]!;
    const p = sigmoid(a0 + a1 * x);
    const w = Math.max(1e-9, p * (1 - p));
    h00 += w;
    h01 += w * x;
    h11 += w * x * x;
  }
  const det = h00 * h11 - h01 * h01;
  if (!Number.isFinite(det) || det <= 1e-12) return { valid: false, tHat: 1, gammaHat: 1, seT: Infinity };

  const cov00 = h11 / det;
  const cov01 = -h01 / det;
  const cov11 = h00 / det;

  const tHat = meanX - a0 / a1;
  const dt0 = -1 / a1;
  const dt1 = a0 / (a1 * a1);
  const varT = dt0 * dt0 * cov00 + 2 * dt0 * dt1 * cov01 + dt1 * dt1 * cov11;
  if (!Number.isFinite(varT) || varT < 0) return { valid: false, tHat: 1, gammaHat: 1, seT: Infinity };

  return { valid: true, tHat, gammaHat: a1, seT: Math.sqrt(varT) };
}

/**
 * vCache's upper-bounded exploration probability tau_hat (arXiv 2502.03771v4, Eq. 11 & Appendix C).
 * Returns 0 when the confidence-bounded correctness probability already clears 1 - delta,
 * or 1 when the entry cannot yet safely exploit.
 */
export function vcacheExploreProb(similarity: number, fit: SigmoidFit, delta: number): number {
  if (!fit.valid || delta <= 0) return 1;
  let bestTau = 1;
  for (const [eps, z] of EPSILON_GRID) {
    const tUpper = fit.tHat + z * fit.seT;
    const pLow = (1 - eps) * sigmoid(fit.gammaHat * (similarity - tUpper));
    if (pLow >= 1 - delta) return 0;
    const tau = (1 - delta - pLow) / Math.max(1e-12, 1 - pLow);
    if (tau < bestTau) bestTau = tau;
  }
  return Math.max(0, Math.min(1, bestTau));
}

export interface LearnedStreamResult {
  delta: number;
  requests: number;
  hits: number;
  wrongHits: number;
  /** hits / requests */
  hitRate: number;
  /** wrongHits / requests (vCache's definition of error rate) */
  errorRate: number;
  /** wrongHits / hits */
  wrongAmongHits: number;
  errorRateCi: [number, number];
  cacheSize: number;
  /** Requests that had a nearest neighbor but explored (cold start or randomized exploration). */
  explorations: number;
  /** Share of queries where HNSW matched brute-force nearest neighbor (sampled every 100th). */
  indexRecall: { checked: number; agreed: number };
}

export interface VcacheLearnedOptions {
  limit?: number;
  /** Minimum real observations on a cached entry before it is allowed to exploit (paper default: 6). */
  minObservations?: number;
  /** Seed for deterministic exploration coin flips. */
  seed?: number;
  /** Whether an explored prompt whose answer matches nn(x) is also inserted as its own cache entry. */
  insertOnCorrectExplore?: boolean;
}

/**
 * Clean-room implementation of vCache's online per-entry learned threshold policy (arXiv 2502.03771v4, Algorithm 1 & §4).
 * Replays an embedded stream in dataset order, maintaining per-entry observations O(y), fitting a local sigmoid +
 * Delta-method confidence bound on demand, and exploring with probability tau_hat to respect error bound `delta`.
 */
export function replayVcacheLearned(
  stream: { classes: number[]; embeddings: Float32Array; dimensions: number },
  deltas: number[],
  options: VcacheLearnedOptions = {},
): LearnedStreamResult[] {
  const limit = options.limit ?? stream.classes.length;
  const minObservations = options.minObservations ?? 6;
  const seed = options.seed ?? 42;
  const insertOnCorrectExplore = options.insertOnCorrectExplore ?? false;
  return deltas.map((delta) => replayOneLearned(stream, delta, limit, minObservations, seed, insertOnCorrectExplore));
}

function replayOneLearned(
  stream: { classes: number[]; embeddings: Float32Array; dimensions: number },
  delta: number,
  limit: number,
  minObservations: number,
  seed: number,
  insertOnCorrectExplore: boolean,
): LearnedStreamResult {
  const d = stream.dimensions;
  const rand = rng(seed);
  const index = new Index({ dimensions: d, metric: MetricKind.Cos, quantization: ScalarKind.F32, connectivity: 32, expansion_add: 256, expansion_search: 512, multi: false });
  const cachedClass: number[] = [];
  const cachedRow: number[] = [];
  const observations: Array<Array<readonly [number, 0 | 1]>> = [];
  const fits: Array<SigmoidFit | null> = [];

  let hits = 0;
  let wrong = 0;
  let explorations = 0;
  let checked = 0;
  let agreed = 0;

  for (let i = 0; i < limit; i++) {
    const v = stream.embeddings.subarray(i * d, (i + 1) * d);
    const cls = stream.classes[i]!;
    let served = false;
    let nnIdx = -1;
    let sim = 0;

    if (cachedClass.length > 0) {
      const m = index.search(v, 1, 1);
      nnIdx = Number(m.keys[0]!);
      if (i % 500 === 0) {
        checked++;
        if (exactNearest(v, stream.embeddings, cachedRow, d) === nnIdx) agreed++;
      }
      sim = Math.max(0, Math.min(1, 1 - m.distances[0]!));

      const obs = observations[nnIdx]!;
      let tau = 1;
      if (obs.length >= minObservations) {
        let fit = fits[nnIdx];
        if (!fit) {
          fit = fitEntrySigmoid(obs);
          fits[nnIdx] = fit;
        }
        tau = vcacheExploreProb(sim, fit, delta);
      }

      if (tau === 0 || rand() > tau) {
        served = true;
        hits++;
        if (cachedClass[nnIdx] !== cls) wrong++;
      } else {
        explorations++;
      }
    }

    if (!served) {
      let correct: 0 | 1 = 0;
      if (nnIdx >= 0) {
        correct = cachedClass[nnIdx] === cls ? 1 : 0;
        observations[nnIdx]!.push([sim, correct]);
        fits[nnIdx] = null; // Invalidate cached fit for this entry.
      }
      if (nnIdx < 0 || correct === 0 || insertOnCorrectExplore) {
        index.add(BigInt(cachedClass.length), v);
        cachedClass.push(cls);
        cachedRow.push(i);
        observations.push([]);
        fits.push(null);
      }
    }
  }

  return {
    delta,
    requests: limit,
    hits,
    wrongHits: wrong,
    hitRate: hits / Math.max(1, limit),
    errorRate: wrong / Math.max(1, limit),
    wrongAmongHits: wrong / Math.max(1, hits),
    errorRateCi: wilson(wrong, limit),
    cacheSize: cachedClass.length,
    explorations,
    indexRecall: { checked, agreed },
  };
}

export interface RedisVlStreamResult extends StreamResult {
  /** RedisVL configures a cosine distance ceiling: distance = 1 - cosine_similarity <= distanceThreshold. */
  distanceThreshold: number;
}

/**
 * RedisVL SemanticCache baseline: stores vectors in a cosine index and returns a hit whenever the nearest neighbor's
 * cosine distance (1 - cosine_similarity) is at or below `distanceThreshold` (RedisVL default: 0.10 => similarity 0.90).
 */
export function replayRedisVlBaseline(
  stream: { classes: number[]; embeddings: Float32Array; dimensions: number },
  distanceThresholds: readonly number[],
  limit = stream.classes.length,
): RedisVlStreamResult[] {
  return distanceThresholds.map((distanceThreshold) => {
    const res = replayOne(stream, 1 - distanceThreshold, limit);
    return { ...res, distanceThreshold };
  });
}

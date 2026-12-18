import { describe, expect, it } from "vitest";
import { parseCsv } from "../src/data.ts";
import { evaluatePairs, fitEntrySigmoid, replayRedisVlBaseline, replayStaticThreshold, replayVcacheLearned, vcacheExploreProb } from "../src/policies.ts";
import { dot, gaussian, normalQuantile, normalize, percentile, rng, wilson } from "../src/stats.ts";

describe("evaluatePairs (the audit's pairwise setup)", () => {
  const pairs = [
    { similarity: 0.95, duplicate: true, verifier: 0.9 },
    { similarity: 0.9, duplicate: false, verifier: 0.2 },
    { similarity: 0.85, duplicate: true, verifier: 0.7 },
    { similarity: 0.5, duplicate: true, verifier: 0.9 },
  ];

  it("counts hits, wrong hits among hits, and duplicates caught", () => {
    const r = evaluatePairs(pairs, 0.8);
    expect(r.hits).toBe(3);
    expect(r.hitRate).toBeCloseTo(3 / 4);
    expect(r.wrongAmongHits).toBeCloseTo(1 / 3);
    expect(r.duplicatesCaught).toBeCloseTo(2 / 3);
  });

  it("treats the threshold as inclusive", () => {
    expect(evaluatePairs(pairs, 0.85).hits).toBe(3);
  });

  it("requires the verifier's yes when a verifier threshold is set", () => {
    const r = evaluatePairs(pairs, 0.8, 0.5);
    expect(r.hits).toBe(2);
    expect(r.wrongHits).toBe(0);
  });
});

/** Brute-force version of the replay, to check the HNSW-based one returns the same counts. */
function bruteReplay(classes: number[], emb: Float32Array, d: number, threshold: number): { hits: number; wrong: number } {
  const cached: number[] = [];
  let hits = 0;
  let wrong = 0;
  for (let i = 0; i < classes.length; i++) {
    const v = emb.subarray(i * d, (i + 1) * d);
    let best = -2;
    let bestIdx = -1;
    for (const j of cached) {
      const s = dot(v, emb, j * d);
      if (s > best) {
        best = s;
        bestIdx = j;
      }
    }
    if (bestIdx >= 0 && best >= threshold) {
      hits++;
      if (classes[bestIdx] !== classes[i]) wrong++;
    } else cached.push(i);
  }
  return { hits, wrong };
}

describe("replayStaticThreshold (vCache's static baseline)", () => {
  it("matches a brute-force replay on clustered synthetic data", () => {
    const d = 64;
    const n = 3000;
    const normal = gaussian(rng(1));
    const centres = Array.from({ length: 150 }, () => normalize(Float32Array.from({ length: d }, normal)));
    const classes: number[] = [];
    const emb = new Float32Array(n * d);
    for (let i = 0; i < n; i++) {
      const c = Math.floor(Math.abs(normal()) * 1e6) % centres.length;
      classes.push(c);
      const v = Float32Array.from(centres[c]!, (x) => x + 0.08 * normal());
      emb.set(normalize(v), i * d);
    }
    for (const threshold of [0.7, 0.8, 0.9]) {
      const [r] = replayStaticThreshold({ classes, embeddings: emb, dimensions: d }, [threshold]);
      const brute = bruteReplay(classes, emb, d, threshold);
      expect(r!.hits).toBe(brute.hits);
      expect(r!.wrongHits).toBe(brute.wrong);
      expect(r!.errorRate).toBeCloseTo(brute.wrong / n);
    }
  });

  it("serves nothing from an empty cache and caches every miss", () => {
    const emb = new Float32Array([1, 0, 0, 1]);
    const [r] = replayStaticThreshold({ classes: [1, 2], embeddings: emb, dimensions: 2 }, [0.5]);
    expect(r).toMatchObject({ hits: 0, cacheSize: 2 });
  });
});

describe("stats", () => {
  it("computes nearest-rank percentiles", () => {
    const xs = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(xs, 50)).toBe(50);
    expect(percentile(xs, 99)).toBe(99);
  });

  it("gives a Wilson interval that contains the observed rate", () => {
    const [lo, hi] = wilson(32, 100);
    expect(lo).toBeLessThan(0.32);
    expect(hi).toBeGreaterThan(0.32);
    expect(wilson(0, 0)).toEqual([0, 1]);
  });

  it("approximates the standard normal quantile accurately", () => {
    expect(normalQuantile(0.5)).toBe(0);
    expect(normalQuantile(0.95)).toBeCloseTo(1.6448536, 5);
    expect(normalQuantile(0.975)).toBeCloseTo(1.959964, 5);
    expect(normalQuantile(0.99)).toBeCloseTo(2.3263479, 5);
    expect(normalQuantile(0.025)).toBeCloseTo(-1.959964, 5);
  });
});

describe("replayVcacheLearned (per-entry logistic thresholds with Delta-method bounds)", () => {
  it("fits a clean logistic transition and lowers exploration probability above the threshold", () => {
    const obs: Array<readonly [number, 0 | 1]> = [
      [0.65, 0],
      [0.7, 0],
      [0.75, 0],
      [0.78, 0],
      [0.86, 1],
      [0.9, 1],
      [0.92, 1],
      [0.95, 1],
      [0.97, 1],
      [0.99, 1],
    ];
    const fit = fitEntrySigmoid(obs);
    expect(fit.valid).toBe(true);
    expect(fit.tHat).toBeGreaterThan(0.78);
    expect(fit.tHat).toBeLessThan(0.86);
    expect(fit.gammaHat).toBeGreaterThan(20);
    expect(fit.seT).toBeGreaterThan(0);

    const tauFar = vcacheExploreProb(0.7, fit, 0.05);
    const tauClose = vcacheExploreProb(0.99, fit, 0.05);
    expect(tauFar).toBeGreaterThan(0.9);
    expect(tauClose).toBeLessThan(0.2);

    // More observations tighten SE(t_hat) and drive exploration at high similarity down to 0.
    const denser = fitEntrySigmoid([...obs, ...obs, ...obs]);
    expect(denser.seT).toBeLessThan(fit.seT);
    expect(vcacheExploreProb(0.99, denser, 0.05)).toBe(0);
  });

  it("respects the error budget on clustered synthetic data and gets more hits at looser delta", () => {
    const d = 32;
    const n = 2500;
    const normal = gaussian(rng(11));
    const centres = Array.from({ length: 40 }, () => normalize(Float32Array.from({ length: d }, normal)));
    const classes: number[] = [];
    const emb = new Float32Array(n * d);
    for (let i = 0; i < n; i++) {
      const c = Math.floor(Math.abs(normal()) * 1e6) % centres.length;
      classes.push(c);
      const v = Float32Array.from(centres[c]!, (x) => x + 0.07 * normal());
      emb.set(normalize(v), i * d);
    }
    const [tight, loose] = replayVcacheLearned({ classes, embeddings: emb, dimensions: d }, [0.02, 0.08], { seed: 7 });
    expect(tight!.hits).toBeGreaterThan(0);
    expect(tight!.errorRate).toBeLessThanOrEqual(0.025);
    expect(loose!.errorRate).toBeLessThanOrEqual(0.085);
    expect(loose!.hitRate).toBeGreaterThanOrEqual(tight!.hitRate);
  });

  it("matches RedisVL distance thresholds to 1 - cosine similarity", () => {
    const emb = new Float32Array([1, 0, 0.95, Math.sqrt(1 - 0.95 * 0.95)]);
    const [redis] = replayRedisVlBaseline({ classes: [1, 1], embeddings: emb, dimensions: 2 }, [0.1]);
    const [stat] = replayStaticThreshold({ classes: [1, 1], embeddings: emb, dimensions: 2 }, [0.9]);
    expect(redis!.hits).toBe(stat!.hits);
    expect(redis!.distanceThreshold).toBe(0.1);
  });
});

describe("parseCsv", () => {
  it("parses quoted commas and escaped quotes per RFC-4180", () => {
    const rows = parseCsv('type,expect,a,b\nnumber,miss,"Is ""foo"", bar?",plain\r\n');
    expect(rows).toEqual([
      ["type", "expect", "a", "b"],
      ["number", "miss", 'Is "foo", bar?', "plain"],
    ]);
  });
});

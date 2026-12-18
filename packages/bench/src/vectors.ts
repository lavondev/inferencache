// How fast the nearest cached question can be found: USearch's HNSW index against exact (brute-force) search,
// on synthetic vectors. Synthetic data measures speed and recall of the index, not cache quality.
import { exactSearch, Index, MetricKind, ScalarKind } from "usearch";
import { gaussian, normalize, rng, summarize, type Timing } from "./stats.ts";

export interface VectorBenchOptions {
  count: number;
  dimensions: number;
  queries: number;
  /** "clustered": vectors around shared centres, like embeddings of related questions. "uniform": no structure, the hard case for HNSW. */
  shape: "clustered" | "uniform";
  quantization: "f32" | "f16" | "i8";
  connectivity: number;
  expansionAdd: number;
  expansionSearch: number;
  seed: number;
}

export interface VectorBenchResult {
  options: VectorBenchOptions;
  buildSeconds: number;
  /** One query at a time on one thread, as the proxy would ask. */
  hnsw: Timing;
  exactOneThread: Timing;
  exactAllThreads: Timing;
  /** Share of queries where HNSW returned the same nearest vector as exact search. */
  recallAt1: number;
  speedup: number;
}

export const defaultVectorOptions: VectorBenchOptions = {
  count: 500_000,
  dimensions: 384,
  queries: 1_000,
  shape: "clustered",
  quantization: "f32",
  connectivity: 16,
  expansionAdd: 128,
  expansionSearch: 64,
  seed: 7,
};

function makeVectors(options: VectorBenchOptions): { data: Float32Array; queries: Float32Array[] } {
  const { count, dimensions: d, queries, shape } = options;
  const normal = gaussian(rng(options.seed));
  const centres: Float32Array[] = [];
  const centreCount = Math.max(1, Math.round(count / 100));
  if (shape === "clustered") {
    for (let c = 0; c < centreCount; c++) centres.push(normalize(Float32Array.from({ length: d }, normal)));
  }
  const sample = (out: Float32Array, offset: number): void => {
    const centre = shape === "clustered" ? centres[Math.floor(Math.abs(normal() * 1e6)) % centreCount]! : null;
    let norm = 0;
    for (let i = 0; i < d; i++) {
      const v = (centre ? centre[i]! : 0) + (centre ? 0.035 : 1) * normal();
      out[offset + i] = v;
      norm += v * v;
    }
    norm = Math.sqrt(norm);
    for (let i = 0; i < d; i++) out[offset + i]! /= norm;
  };
  const data = new Float32Array(count * d);
  for (let n = 0; n < count; n++) sample(data, n * d);
  const qs: Float32Array[] = [];
  for (let q = 0; q < queries; q++) {
    const v = new Float32Array(d);
    sample(v, 0);
    qs.push(v);
  }
  return { data, queries: qs };
}

function time<T>(fn: () => T): [T, number] {
  const start = performance.now();
  const out = fn();
  return [out, performance.now() - start];
}

export function runVectorBench(partial: Partial<VectorBenchOptions> = {}): VectorBenchResult {
  const options = { ...defaultVectorOptions, ...partial };
  const { data, queries } = makeVectors(options);
  const d = options.dimensions;

  const index = new Index({
    dimensions: d,
    metric: MetricKind.Cos,
    quantization: { f32: ScalarKind.F32, f16: ScalarKind.F16, i8: ScalarKind.I8 }[options.quantization],
    connectivity: options.connectivity,
    expansion_add: options.expansionAdd,
    expansion_search: options.expansionSearch,
    multi: false,
  });
  const keys = new BigUint64Array(options.count);
  for (let i = 0; i < options.count; i++) keys[i] = BigInt(i);
  const [, buildMs] = time(() => index.add(keys, data, 0));

  // Warm up, so the first measured query does not pay for page faults.
  for (const q of queries.slice(0, 20)) index.search(q, 1, 1);

  const hnswTimes: number[] = [];
  const hnswKeys: bigint[] = [];
  for (const q of queries) {
    const [m, ms] = time(() => index.search(q, 1, 1));
    hnswTimes.push(ms);
    hnswKeys.push(m.keys[0]!);
  }

  const exactSample = queries.slice(0, Math.min(queries.length, 200));
  const exactOne: number[] = [];
  const exactAll: number[] = [];
  const exactKeys: bigint[] = [];
  for (const q of exactSample) {
    const [m, ms] = time(() => exactSearch(data, q, d, 1, MetricKind.Cos, 1));
    exactOne.push(ms);
    exactKeys.push((m as { keys: BigUint64Array }).keys[0]!);
    exactAll.push(time(() => exactSearch(data, q, d, 1, MetricKind.Cos, 0))[1]);
  }
  let agree = 0;
  for (let i = 0; i < exactKeys.length; i++) if (exactKeys[i] === hnswKeys[i]) agree++;

  const hnsw = summarize(hnswTimes);
  const exactOneThread = summarize(exactOne);
  return {
    options,
    buildSeconds: buildMs / 1000,
    hnsw,
    exactOneThread,
    exactAllThreads: summarize(exactAll),
    recallAt1: agree / exactKeys.length,
    speedup: exactOneThread.p50Ms / hnsw.p50Ms,
  };
}

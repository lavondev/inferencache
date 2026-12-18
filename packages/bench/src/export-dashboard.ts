// Turns the benchmark results in results/*.json into the data files the results dashboard shows, one JSON file per
// dataset, as {rows, meta}. Each file carries this script's own text, so a reader can see how every number was made.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { detectPlatform } from "./platform.ts";
import { AUDIT_QQP_AT_080, HNSW_500K, VCACHE_TABLE3_LEARNED, VCACHE_TABLE3_STATIC } from "./targets.ts";

const here = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(here, "..", "results");
const OUT = join(RESULTS, "dashboard");
const ownText = readFileSync(fileURLToPath(import.meta.url), "utf8");
const info = detectPlatform();
// Results files from before `compare` existed record only the OS and architecture; all were run on this machine.
const MACHINE = `${info.osName} ${info.osVersion}, ${info.cpu}, ${info.cores} cores, ${info.memoryGb} GB`;

type Json = Record<string, unknown>;
const read = (name: string): Json | null => (existsSync(join(RESULTS, name)) ? (JSON.parse(readFileSync(join(RESULTS, name), "utf8")) as Json) : null);
const round = (x: number, digits = 4): number => Number(x.toFixed(digits));

function write(name: string, input: string, machine: string, rows: Json[]): void {
  mkdirSync(OUT, { recursive: true });
  const meta = [
    { label: "export-dashboard.ts", value: ownText, type: "code", lang: "typescript" },
    { label: "Input", value: `packages/bench/results/${input}` },
    { label: "Measured on", value: machine },
  ];
  writeFileSync(join(OUT, `${name}.json`), `${JSON.stringify({ rows, meta }, null, 1)}\n`);
  console.log(`wrote ${name}.json (${rows.length} rows)`);
}

// HNSW search speed on 500,000 synthetic vectors.
const vectors = read("vectors-500k.json") as unknown as Array<{ options: { shape: string; count: number; dimensions: number }; hnsw: { p50Ms: number; p99Ms: number }; recallAt1: number; buildSeconds: number }> | null;
if (vectors) {
  write(
    "vector_search",
    "vectors-500k.json",
    MACHINE,
    vectors.map((r) => ({
      data: r.options.shape === "clustered" ? "Clustered (like real embeddings)" : "Uniform random (worst case)",
      vectors: r.options.count,
      dimensions: r.options.dimensions,
      median_ms: round(r.hnsw.p50Ms),
      p99_ms: round(r.hnsw.p99Ms),
      recall: round(r.recallAt1),
      build_seconds: round(r.buildSeconds, 1),
      published_median_ms: HNSW_500K.p50Ms,
      published_recall: HNSW_500K.recall,
    })),
  );
}

// The audit's Quora numbers at threshold 0.80, and the full threshold sweep for the chart.
const qqp = read("qqp.json") as { results: Record<string, { model: string; sweep: Array<{ threshold: number; hitRate: number; wrongAmongHits: number; duplicatesCaught: number }> }> } | null;
if (qqp) {
  const names: Record<string, string> = { minilm: "all-MiniLM-L6-v2", bge: "bge-small-en-v1.5" };
  const at080 = Object.entries(qqp.results).flatMap(([id, r]) => {
    const m = r.sweep.find((s) => s.threshold === 0.8);
    const pub = AUDIT_QQP_AT_080[id];
    if (!m || !pub) return [];
    return [
      { model: names[id] ?? id, measure: "Hits", measured: round(m.hitRate), published: pub.hitRate, gap_points: round(100 * (m.hitRate - pub.hitRate), 1) },
      { model: names[id] ?? id, measure: "Wrong among hits", measured: round(m.wrongAmongHits), published: pub.wrongAmongHits, gap_points: round(100 * (m.wrongAmongHits - pub.wrongAmongHits), 1) },
      { model: names[id] ?? id, measure: "Duplicates caught", measured: round(m.duplicatesCaught), published: pub.duplicatesCaught, gap_points: round(100 * (m.duplicatesCaught - pub.duplicatesCaught), 1) },
    ];
  });
  write("quora_check", "qqp.json", MACHINE, at080);
  write(
    "quora_sweep",
    "qqp.json",
    MACHINE,
    Object.entries(qqp.results).flatMap(([id, r]) =>
      r.sweep.map((s) => ({ model: names[id] ?? id, threshold: s.threshold, hit_rate: round(s.hitRate), wrong_among_hits: round(s.wrongAmongHits), duplicates_caught: round(s.duplicatesCaught) })),
    ),
  );
}

// vCache Table 3 (static, per-entry learned thresholds, and RedisVL distance baseline).
const vcacheComp = read("vcache-comparison-63796.json") as {
  static: Array<{ threshold: number; hitRate: number; errorRate: number; indexRecall: { checked: number; agreed: number } }>;
  learned: Array<{ delta: number; hitRate: number; errorRate: number; wrongAmongHits: number; cacheSize: number }>;
  redisVl: Array<{ distanceThreshold: number; threshold: number; hitRate: number; errorRate: number }>;
} | null;
const vcacheStatic = read("vcache-static-63796.json") as { results: Array<{ threshold: number; hitRate: number; errorRate: number; indexRecall: { checked: number; agreed: number } }> } | null;
const staticRows = vcacheComp?.static ?? vcacheStatic?.results ?? null;
if (staticRows) {
  write(
    "vcache_check",
    vcacheComp ? "vcache-comparison-63796.json" : "vcache-static-63796.json",
    MACHINE,
    staticRows.map((r) => {
      const pub = VCACHE_TABLE3_STATIC.find((p) => p.threshold === r.threshold)!;
      return {
        threshold: r.threshold,
        hit_rate: round(r.hitRate),
        published_hit_rate: pub.hitRate,
        hit_gap_points: round(100 * (r.hitRate - pub.hitRate), 1),
        error_rate: round(r.errorRate),
        published_error_rate: pub.errorRate,
        error_gap_points: round(100 * (r.errorRate - pub.errorRate), 1),
        index_checks: r.indexRecall.checked,
        index_agreed: r.indexRecall.agreed,
      };
    }),
  );
}
if (vcacheComp) {
  write(
    "vcache_learned",
    "vcache-comparison-63796.json",
    MACHINE,
    [
      ...vcacheComp.learned.map((r) => {
        const pub = VCACHE_TABLE3_LEARNED.find((p) => p.delta === r.delta);
        return {
          policy: "vCache per-entry learned",
          setting: `delta=${r.delta}`,
          hit_rate: round(r.hitRate),
          published_hit_rate: pub?.hitRate ?? null,
          error_rate: round(r.errorRate),
          published_error_rate: pub?.errorRate ?? null,
          wrong_among_hits: round(r.wrongAmongHits),
        };
      }),
      ...vcacheComp.redisVl.map((r) => ({
        policy: "RedisVL static distance",
        setting: `dist<=${r.distanceThreshold}`,
        hit_rate: round(r.hitRate),
        published_hit_rate: null,
        error_rate: round(r.errorRate),
        published_error_rate: null,
        wrong_among_hits: round(r.errorRate / Math.max(1e-9, r.hitRate)),
      })),
    ],
  );
}

// Hard-case traps (negation, numbers, units, role swaps, etc.) and PAWS with vs without verifiers.
const hardcases = read("hardcases.json") as {
  embeddingOnly: { byType: Record<string, { n: number; expectHit: boolean; minilm080: number; minilm095: number; minilm099: number; bge080: number }> };
  verifiers: Record<string, { repo: string; singlePairLatencyMs: { p50Ms: number; p95Ms: number }; hardCasesByType: Record<string, { passAt05: number; passAt08: number }> }>;
} | null;
if (hardcases) {
  const quora = hardcases.verifiers["quora-distilroberta"];
  const nli = hardcases.verifiers["nli-minilm"];
  write(
    "hardcases",
    "hardcases.json",
    MACHINE,
    Object.entries(hardcases.embeddingOnly.byType).map(([type, r]) => ({
      type,
      expect: r.expectHit ? "hit" : "miss",
      pairs: r.n,
      minilm_080: round(r.minilm080),
      minilm_095: round(r.minilm095),
      minilm_099: round(r.minilm099),
      bge_080: round(r.bge080),
      quora_ce_05: quora?.hardCasesByType[type] ? round(quora.hardCasesByType[type]!.passAt05) : null,
      nli_bidir_05: nli?.hardCasesByType[type] ? round(nli.hardCasesByType[type]!.passAt05) : null,
    })),
  );
}

// Every way to run the models on this machine, from `bench compare`.
for (const name of ["compare-darwin-arm64.json"]) {
  const c = read(name) as {
    platform: { osName: string; osVersion: string; cpu: string; cores: number; memoryGb: number };
    embed: Array<Json>;
    verify: Array<Json>;
    recommended: { embed: string | null; verify: string | null };
  } | null;
  if (!c) continue;
  const p = c.platform;
  const machine = `${p.osName} ${p.osVersion}, ${p.cpu}, ${p.cores} cores, ${p.memoryGb} GB`;
  const rows = [...c.embed, ...c.verify].map((r) => {
    const run = r["run"] as { ok: boolean; error?: string; single?: { p50Ms: number; p95Ms: number }; batch?: { meanMs: number }; rssAddedMb?: number; loadMs?: number };
    const spec = r["spec"] as { kind: string; precision: string; backend: string };
    const label = r["label"] as string;
    return {
      job: spec.kind === "embed" ? "Embedding" : "Verifier",
      option: label,
      uses: r["hardware"],
      precision: spec.precision,
      backend: spec.backend,
      works: run.ok ? "yes" : "no",
      median_ms: run.single ? round(run.single.p50Ms, 2) : null,
      p95_ms: run.single ? round(run.single.p95Ms, 2) : null,
      batch_ms: run.batch ? round(run.batch.meanMs, 1) : null,
      load_ms: run.loadMs ? Math.round(run.loadMs) : null,
      memory_mb: run.rssAddedMb !== undefined ? Math.round(run.rssAddedMb) : null,
      download_mb: Math.round(r["downloadMb"] as number),
      accuracy: r["accuracy"] === null ? null : round(r["accuracy"] as number),
      same_calls_as_cpu: r["agreement"] === null ? null : round(r["agreement"] as number),
      experimental: r["experimental"] ? "yes" : "no",
      recommended: label === c.recommended.embed || label === c.recommended.verify ? "yes" : "no",
      error: run.error ?? null,
    };
  });
  write("backends", name, machine, rows);
}

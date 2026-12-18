#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// M1 benchmark runner. Each command writes its measurements to packages/bench/results/<command>.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  CROSS_ENCODER,
  DATA_DIR,
  ensureFile,
  HARD_CASES,
  loadHardCases,
  loadPaws,
  loadQqp,
  loadVcacheLmArena,
  MODELS,
  PAWS_TEST,
  QQP_VALIDATION,
  VCACHE_LMARENA,
  VERIFIERS,
  type RemoteFile,
} from "./data.ts";
import { qqpSample } from "./candidate.ts";
import { runComparison, toMarkdown } from "./compare.ts";
import { CrossEncoder, Encoder } from "./models.ts";
import { bestAtWrongBudget, evaluatePairs, replayRedisVlBaseline, replayStaticThreshold, replayVcacheLearned, type ScoredPair } from "./policies.ts";
import { summarize } from "./stats.ts";
import { AUDIT_QQP_AT_080, AUDIT_QQP_AT_099, AUDIT_STAGE1_MINILM, HNSW_500K, REDISVL_DISTANCE_THRESHOLDS, VCACHE_TABLE3_LEARNED, VCACHE_TABLE3_STATIC } from "./targets.ts";
import { runVectorBench } from "./vectors.ts";

const RESULTS = join(dirname(fileURLToPath(import.meta.url)), "..", "results");
const log = (line: string): void => void process.stderr.write(`${line}\n`);
const pct = (x: number): string => `${(100 * x).toFixed(1)}%`;

function save(name: string, data: unknown): void {
  mkdirSync(RESULTS, { recursive: true });
  const path = join(RESULTS, `${name}.json`);
  writeFileSync(path, `${JSON.stringify({ measuredAt: new Date().toISOString(), node: process.version, platform: `${process.platform}-${process.arch}`, ...(data as object) }, null, 2)}\n`);
  log(`saved ${path}`);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    count: { type: "string" },
    shape: { type: "string" },
    quantization: { type: "string" },
    limit: { type: "string" },
    "rerun-static": { type: "boolean", default: false },
  },
});

function filesFor(what: string): RemoteFile[] {
  const model = (id: string): RemoteFile[] => Object.values(MODELS[id]!.files).filter((f): f is RemoteFile => !!f);
  const verifierInt8 = (id: string): RemoteFile[] => {
    const f = VERIFIERS[id]!.files;
    return [f.onnxInt8, f.tokenizer, f.tokenizerConfig];
  };
  switch (what) {
    case "models":
      return [...model("minilm"), ...model("bge"), ...Object.values(CROSS_ENCODER.files)];
    case "qqp":
      return [...model("minilm"), ...model("bge"), QQP_VALIDATION];
    case "hardcases":
      return [...model("minilm"), ...model("bge"), ...verifierInt8("quora-distilroberta"), ...verifierInt8("nli-minilm"), HARD_CASES, PAWS_TEST, QQP_VALIDATION];
    default:
      return [];
  }
}

async function embedPairs(enc: Encoder, pairs: Array<{ a: string; b: string }>, label: string): Promise<number[]> {
  const sims: number[] = [];
  for (let i = 0; i < pairs.length; i += 64) {
    const chunk = pairs.slice(i, i + 64);
    const [ea, eb] = await Promise.all([enc.embed(chunk.map((p) => p.a)), enc.embed(chunk.map((p) => p.b))]);
    chunk.forEach((_, j) => {
      let s = 0;
      const a = ea[j]!;
      const b = eb[j]!;
      for (let k = 0; k < a.length; k++) s += a[k]! * b[k]!;
      sims.push(s);
    });
    if (i > 0 && i % 3200 === 0) log(`${label}: ${i}/${pairs.length}`);
  }
  return sims;
}

async function verifyPairs(ce: CrossEncoder, pairs: Array<{ a: string; b: string }>, bidirectional: boolean, label: string): Promise<number[]> {
  const scores: number[] = [];
  for (let i = 0; i < pairs.length; i += 32) {
    const chunk = pairs.slice(i, i + 32).map((p): [string, string] => [p.a, p.b]);
    const s = bidirectional ? await ce.scoreBidirectional(chunk) : await ce.score(chunk);
    scores.push(...s);
    if (i > 0 && i % 1600 === 0) log(`${label}: ${i}/${pairs.length}`);
  }
  return scores;
}

async function main(): Promise<void> {
  const command = positionals[0] ?? "help";

  if (command === "list") {
    const all = [...new Set([...filesFor("models"), ...filesFor("qqp"), ...filesFor("hardcases")])];
    for (const f of all) console.log(`${(f.bytes / 1e6).toFixed(1).padStart(7)} MB  ${f.url}`);
    console.log(`${(VCACHE_LMARENA.approxBytes / 1e6).toFixed(1).padStart(7)} MB  ${VCACHE_LMARENA.url} (columns ${VCACHE_LMARENA.columns.join(", ")} only)`);
    console.log(`Stored in ${DATA_DIR}`);
    return;
  }

  if (command === "fetch") {
    for (const f of [...new Set([...filesFor("models"), ...filesFor("qqp"), ...filesFor("hardcases")])]) await ensureFile(f, log);
    const stream = await loadVcacheLmArena(log);
    log(`all files ready in ${DATA_DIR} (vCache LM Arena: ${stream.classes.length} prompts)`);
    return;
  }

  if (command === "vectors") {
    const result = runVectorBench({
      ...(values.count ? { count: Number(values.count) } : {}),
      ...(values.shape ? { shape: values.shape as "clustered" | "uniform" } : {}),
      ...(values.quantization ? { quantization: values.quantization as "f32" | "f16" | "i8" } : {}),
    });
    console.log(`HNSW p50 ${result.hnsw.p50Ms.toFixed(3)} ms, p99 ${result.hnsw.p99Ms.toFixed(3)} ms, recall@1 ${result.recallAt1.toFixed(3)} at ${result.options.count} vectors (published: ${HNSW_500K.p50Ms} ms, ${HNSW_500K.recall})`);
    save(`vectors-${result.options.shape}-${result.options.quantization}-${result.options.count}`, { result, published: HNSW_500K });
    return;
  }

  if (command === "compare") {
    for (const f of filesFor("models")) await ensureFile(f, log);
    const comparison = await runComparison(log);
    const markdown = toMarkdown(comparison);
    console.log(markdown);
    const p = comparison.platform;
    const name = `compare-${p.os}-${p.arch}`;
    // Per-pair scores are only needed for the analysis; leave them out of the saved file.
    const strip = (rows: typeof comparison.embed) => rows.map((r) => ({ ...r, run: { ...r.run, scores: undefined } }));
    save(name, { ...comparison, embed: strip(comparison.embed), verify: strip(comparison.verify), recommended: { embed: comparison.recommended.embed?.label ?? null, verify: comparison.recommended.verify?.label ?? null } });
    mkdirSync(RESULTS, { recursive: true });
    writeFileSync(join(RESULTS, `${name}.md`), `${markdown}\n`);
    return;
  }

  if (command === "qqp") {
    for (const f of filesFor("qqp")) await ensureFile(f, log);
    const qqp = await loadQqp(log);
    log(`QQP validation: ${qqp.length} pairs, ${pct(qqp.filter((p) => p.duplicate).length / qqp.length)} duplicates`);
    const out: Record<string, unknown> = {};
    for (const id of ["minilm", "bge"] as const) {
      const spec = MODELS[id]!;
      const enc = await Encoder.load({ onnx: await ensureFile(spec.files.onnx), tokenizer: await ensureFile(spec.files.tokenizer), tokenizerConfig: await ensureFile(spec.files.tokenizerConfig), pooling: spec.pooling, maxLength: spec.maxLength, executionProviders: ["cpu"] });
      const scored: ScoredPair[] = [];
      const started = performance.now();
      for (let i = 0; i < qqp.length; i += 64) {
        const chunk = qqp.slice(i, i + 64);
        const [ea, eb] = await Promise.all([enc.embed(chunk.map((p) => p.a)), enc.embed(chunk.map((p) => p.b))]);
        chunk.forEach((p, j) => {
          let s = 0;
          const a = ea[j]!;
          const b = eb[j]!;
          for (let k = 0; k < a.length; k++) s += a[k]! * b[k]!;
          scored.push({ similarity: s, duplicate: p.duplicate });
        });
        if (i % 6400 === 0) log(`${id}: ${i}/${qqp.length}`);
      }
      const sweep = [0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 0.97, 0.98, 0.99].map((t) => evaluatePairs(scored, t));
      const at080 = sweep.find((r) => r.threshold === 0.8)!;
      const at099 = sweep.find((r) => r.threshold === 0.99)!;
      const target = AUDIT_QQP_AT_080[id]!;
      console.log(
        `${id.padEnd(7)} @0.80 hits ${pct(at080.hitRate)} (pub ${pct(target.hitRate)}), wrong among hits ${pct(at080.wrongAmongHits)} (pub ${pct(target.wrongAmongHits)}), duplicates caught ${pct(at080.duplicatesCaught)} (pub ${pct(target.duplicatesCaught)})`,
      );
      console.log(
        `${"".padEnd(7)} @0.99 wrong among hits ${pct(at099.wrongAmongHits)}, duplicates caught ${pct(at099.duplicatesCaught)} (pub range ${AUDIT_QQP_AT_099.wrongAmongHits.map(pct).join("–")}, ${AUDIT_QQP_AT_099.duplicatesCaught.map(pct).join("–")})`,
      );
      out[id] = { model: spec.repo, embedSeconds: (performance.now() - started) / 1000, sweep, published080: target };
    }
    save("qqp", { dataset: "nyu-mll/glue qqp validation", pairs: qqp.length, results: out, published099: AUDIT_QQP_AT_099 });
    return;
  }

  if (command === "vcache") {
    const stream = await loadVcacheLmArena(log);
    const limit = values.limit ? Number(values.limit) : stream.classes.length;
    log(`LM Arena: ${stream.classes.length} of ${stream.totalRows} rows usable, ${new Set(stream.classes).size} classes, ${stream.dimensions} dimensions; replaying ${limit}`);
    const staticFile = join(RESULTS, `vcache-static-${limit}.json`);
    let staticResults: ReturnType<typeof replayStaticThreshold>;
    if (!values["rerun-static"] && existsSync(staticFile)) {
      const cached = JSON.parse(readFileSync(staticFile, "utf8")) as { results: ReturnType<typeof replayStaticThreshold> };
      staticResults = cached.results;
      log(`reusing existing static baseline from ${staticFile} (pass --rerun-static to recompute)`);
    } else {
      staticResults = [];
      for (const p of VCACHE_TABLE3_STATIC) {
        const [r] = replayStaticThreshold(stream, [p.threshold], limit);
        staticResults.push(r!);
        console.log(`static ${r!.threshold}: hit rate ${pct(r!.hitRate)} (pub ${pct(p.hitRate)}), error rate ${pct(r!.errorRate)} (pub ${pct(p.errorRate)}); index ${r!.indexRecall.agreed}/${r!.indexRecall.checked}`);
      }
      save(`vcache-static-${limit}`, { dataset: VCACHE_LMARENA.url, embedding: "emb_e5_large_v2", order: "dataset order", results: staticResults, published: VCACHE_TABLE3_STATIC });
    }
    const learnedResults: ReturnType<typeof replayVcacheLearned> = [];
    for (const p of VCACHE_TABLE3_LEARNED) {
      const [r] = replayVcacheLearned(stream, [p.delta], { limit });
      learnedResults.push(r!);
      console.log(`vCache learned delta=${r!.delta}: hit rate ${pct(r!.hitRate)} (pub ${pct(p.hitRate)}), error rate ${pct(r!.errorRate)} (pub ${pct(p.errorRate)}), wrong among hits ${pct(r!.wrongAmongHits)}, cache ${r!.cacheSize}, index ${r!.indexRecall.agreed}/${r!.indexRecall.checked}`);
    }
    const redisVlResults: ReturnType<typeof replayRedisVlBaseline> = [];
    for (const dist of REDISVL_DISTANCE_THRESHOLDS) {
      const [r] = replayRedisVlBaseline(stream, [dist], limit);
      redisVlResults.push(r!);
      console.log(`RedisVL dist<=${r!.distanceThreshold} (cos>=${r!.threshold.toFixed(2)}): hit rate ${pct(r!.hitRate)}, error rate ${pct(r!.errorRate)}, index ${r!.indexRecall.agreed}/${r!.indexRecall.checked}`);
    }
    save(`vcache-comparison-${limit}`, {
      dataset: VCACHE_LMARENA.url,
      embedding: "emb_e5_large_v2",
      order: "dataset order",
      static: staticResults,
      learned: learnedResults,
      redisVl: redisVlResults,
      published: { static: VCACHE_TABLE3_STATIC, learned: VCACHE_TABLE3_LEARNED },
    });
    return;
  }

  if (command === "hardcases") {
    for (const f of filesFor("hardcases")) await ensureFile(f, log);
    const hardCases = await loadHardCases(log);
    const pawsAll = await loadPaws(log);
    const pawsLimit = values.limit ? Math.min(Number(values.limit), pawsAll.length) : Math.min(2000, pawsAll.length);
    const paws = pawsAll.slice(0, pawsLimit);
    const qqp = qqpSample(await loadQqp(log), 3000);
    log(`Loaded ${hardCases.length} Stage 1 hard-case pairs, ${paws.length}/${pawsAll.length} PAWS test pairs, ${qqp.length} QQP sample pairs`);

    const minilmSpec = MODELS["minilm"]!;
    const bgeSpec = MODELS["bge"]!;
    const minilm = await Encoder.load({
      onnx: await ensureFile(minilmSpec.files.onnx),
      tokenizer: await ensureFile(minilmSpec.files.tokenizer),
      tokenizerConfig: await ensureFile(minilmSpec.files.tokenizerConfig),
      pooling: minilmSpec.pooling,
      maxLength: minilmSpec.maxLength,
      executionProviders: ["cpu"],
    });
    const bge = await Encoder.load({
      onnx: await ensureFile(bgeSpec.files.onnx),
      tokenizer: await ensureFile(bgeSpec.files.tokenizer),
      tokenizerConfig: await ensureFile(bgeSpec.files.tokenizerConfig),
      pooling: bgeSpec.pooling,
      maxLength: bgeSpec.maxLength,
      executionProviders: ["cpu"],
    });

    log("Embedding hard cases, PAWS, and QQP sample with MiniLM & BGE-small...");
    const hcMinilm = await embedPairs(minilm, hardCases, "hc/minilm");
    const hcBge = await embedPairs(bge, hardCases, "hc/bge");
    const pawsMinilm = await embedPairs(minilm, paws, "paws/minilm");
    const qqpMinilm = await embedPairs(minilm, qqp, "qqp/minilm");

    const verifiersOut: Record<string, unknown> = {};
    for (const vid of ["quora-distilroberta", "nli-minilm"] as const) {
      const vspec = VERIFIERS[vid]!;
      log(`Loading verifier ${vid} (int8 CPU)...`);
      const ce = await CrossEncoder.load({
        onnx: await ensureFile(vspec.files.onnxInt8),
        tokenizer: await ensureFile(vspec.files.tokenizer),
        tokenizerConfig: await ensureFile(vspec.files.tokenizerConfig),
        maxLength: vspec.maxLength,
        padTokenId: vspec.padTokenId,
        scoring: vspec.scoring,
        executionProviders: ["cpu"],
      });

      // Measure single-pair latency on 200 real pairs after warm-up.
      for (const p of hardCases.slice(0, 20)) await (vspec.bidirectional ? ce.scoreBidirectional([[p.a, p.b]]) : ce.score([[p.a, p.b]]));
      const singleMs: number[] = [];
      for (const p of hardCases.slice(0, 200)) {
        const t = performance.now();
        await (vspec.bidirectional ? ce.scoreBidirectional([[p.a, p.b]]) : ce.score([[p.a, p.b]]));
        singleMs.push(performance.now() - t);
      }
      const latency = summarize(singleMs);
      log(`${vid} single-pair latency: p50 ${latency.p50Ms.toFixed(2)} ms, p95 ${latency.p95Ms.toFixed(2)} ms`);

      const hcScores = await verifyPairs(ce, hardCases, vspec.bidirectional, `hc/${vid}`);
      const pawsScores = await verifyPairs(ce, paws, vspec.bidirectional, `paws/${vid}`);
      const qqpScores = await verifyPairs(ce, qqp, vspec.bidirectional, `qqp/${vid}`);

      const byType: Record<string, { n: number; expectHit: boolean; passAt05: number; passAt08: number }> = {};
      for (const type of [...new Set(hardCases.map((p) => p.type))]) {
        const idxs = hardCases.flatMap((p, i) => (p.type === type ? [i] : []));
        const passAt05 = idxs.filter((i) => hcMinilm[i]! >= 0.7 && hcScores[i]! >= 0.5).length / idxs.length;
        const passAt08 = idxs.filter((i) => hcMinilm[i]! >= 0.7 && hcScores[i]! >= 0.8).length / idxs.length;
        byType[type] = { n: idxs.length, expectHit: hardCases[idxs[0]!]!.duplicate, passAt05, passAt08 };
      }

      const pawsPairs: ScoredPair[] = paws.map((p, i) => ({ similarity: pawsMinilm[i]!, duplicate: p.duplicate, verifier: pawsScores[i]! }));
      const qqpPairs: ScoredPair[] = qqp.map((p, i) => ({ similarity: qqpMinilm[i]!, duplicate: p.duplicate, verifier: qqpScores[i]! }));
      const pawsAt05 = evaluatePairs(pawsPairs, 0.7, 0.5);
      const pawsAt08 = evaluatePairs(pawsPairs, 0.7, 0.8);
      const qqpSweep = [0.5, 0.7, 0.8, 0.9, 0.95].map((vt) => evaluatePairs(qqpPairs, 0.7, vt));
      // Best QQP verifier threshold staying <=5% wrong among hits (floor similarity >= 0.70).
      const qqpCandidates = qqpPairs.filter((p) => p.similarity >= 0.7).map((p) => ({ similarity: p.verifier!, duplicate: p.duplicate }));
      const qqpAt5PctWrong = bestAtWrongBudget(qqpCandidates, 0.05);

      console.log(`\nVerifier: ${vid} (${vspec.repo}, int8 CPU, p50=${latency.p50Ms.toFixed(2)}ms)`);
      console.log(`  PAWS (cos>=0.70, v>=0.50): hits ${pct(pawsAt05.hitRate)}, wrong ${pct(pawsAt05.wrongAmongHits)}, caught ${pct(pawsAt05.duplicatesCaught)}`);
      console.log(`  PAWS (cos>=0.70, v>=0.80): hits ${pct(pawsAt08.hitRate)}, wrong ${pct(pawsAt08.wrongAmongHits)}, caught ${pct(pawsAt08.duplicatesCaught)}`);
      console.log(`  QQP  (cos>=0.70, <=5% wrong): threshold ${qqpAt5PctWrong.threshold?.toFixed(3) ?? "none"}, duplicates caught ${pct(qqpAt5PctWrong.duplicatesCaught)}, wrong ${pct(qqpAt5PctWrong.wrongAmongHits)}`);

      verifiersOut[vid] = {
        repo: vspec.repo,
        precision: "int8",
        bidirectional: vspec.bidirectional,
        note: vspec.note,
        singlePairLatencyMs: latency,
        hardCasesByType: byType,
        paws: { at05: pawsAt05, at08: pawsAt08 },
        qqpSample: { sweep: qqpSweep, bestAt5PctWrong: qqpAt5PctWrong },
      };
    }

    // Embedding-only breakdown by hard-case type (reproducing Stage 1 table).
    const embeddingByType: Record<string, { n: number; expectHit: boolean; minilm080: number; minilm095: number; minilm099: number; bge080: number; bge095: number; bge099: number }> = {};
    console.log("\nHard-case pass rate (embedding cosine only):");
    for (const type of [...new Set(hardCases.map((p) => p.type))]) {
      const idxs = hardCases.flatMap((p, i) => (p.type === type ? [i] : []));
      const rate = (arr: number[], t: number): number => idxs.filter((i) => arr[i]! >= t).length / idxs.length;
      const entry = {
        n: idxs.length,
        expectHit: hardCases[idxs[0]!]!.duplicate,
        minilm080: rate(hcMinilm, 0.8),
        minilm095: rate(hcMinilm, 0.95),
        minilm099: rate(hcMinilm, 0.99),
        bge080: rate(hcBge, 0.8),
        bge095: rate(hcBge, 0.95),
        bge099: rate(hcBge, 0.99),
      };
      embeddingByType[type] = entry;
      console.log(`  ${type.padEnd(22)} (${entry.expectHit ? "HIT " : "MISS"}) MiniLM 0.80=${pct(entry.minilm080)} 0.95=${pct(entry.minilm095)} 0.99=${pct(entry.minilm099)} | BGE 0.80=${pct(entry.bge080)}`);
    }

    const pawsCosine080 = evaluatePairs(paws.map((p, i) => ({ similarity: pawsMinilm[i]!, duplicate: p.duplicate })), 0.8);
    const qqpCosineAt5Pct = bestAtWrongBudget(qqp.map((p, i) => ({ similarity: qqpMinilm[i]!, duplicate: p.duplicate })), 0.05);

    save("hardcases", {
      hardCasesTotal: hardCases.length,
      pawsTotal: paws.length,
      qqpSampleTotal: qqp.length,
      embeddingOnly: { byType: embeddingByType, pawsAt080: pawsCosine080, qqpBestAt5PctWrong: qqpCosineAt5Pct },
      verifiers: verifiersOut,
      publishedStage1Minilm: AUDIT_STAGE1_MINILM,
    });
    return;
  }

  console.log(`Usage: bench <list | fetch | compare | vectors | qqp | vcache | hardcases>
  list       what the other commands download, with sizes
  fetch      download everything listed
  compare    every way to run the models on this machine, side by side, with a recommendation
  vectors    HNSW search speed and recall on synthetic vectors (no download)
  qqp        reproduce the audit's QQP numbers (MiniLM, BGE-small)
  vcache     reproduce vCache Table 3 (static, per-entry learned thresholds, and RedisVL baseline)
  hardcases  evaluate embeddings vs trained verifiers on Stage 1 hard cases, PAWS, and QQP sample`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

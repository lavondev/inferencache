// Measures one option (model, precision, backend) in its own process, so its memory use is its own and a backend
// that crashes cannot take the whole comparison down. Reads a CandidateSpec as JSON from argv, prints a CandidateRun.
import { ensureFile, loadQqp, MODELS, VERIFIERS, type QqpPair, type RemoteFile } from "./data.ts";
import { CrossEncoder, Encoder } from "./models.ts";
import { backendsFor, detectPlatform } from "./platform.ts";
import { summarize, type Timing } from "./stats.ts";

export interface CandidateSpec {
  kind: "embed" | "verify";
  /** A key of MODELS for "embed"; "ms-marco-minilm" for "verify". */
  model: string;
  precision: "fp32" | "int8";
  backend: string;
}

export interface CandidateRun {
  spec: CandidateSpec;
  ok: boolean;
  error?: string;
  loadMs?: number;
  /** One question (embed) or one pair (verify), as the proxy would ask. */
  single?: Timing;
  /** 32 questions (embed) or 50 pairs (verify) in one call. */
  batch?: Timing;
  batchSize?: number;
  rssAddedMb?: number;
  /** Cosine similarity (embed) or verifier score (verify) for each pair in the shared QQP sample. */
  scores?: number[];
}

export const SAMPLE_PAIRS = 3000;

/** Evenly spaced pairs from QQP validation, the same for every option. */
export function qqpSample(all: QqpPair[], n = SAMPLE_PAIRS): QqpPair[] {
  const step = all.length / n;
  return Array.from({ length: n }, (_, i) => all[Math.floor(i * step)]!);
}

export function filesForSpec(spec: CandidateSpec): { onnx: RemoteFile; tokenizer: RemoteFile; tokenizerConfig: RemoteFile } {
  const files = spec.kind === "verify" ? VERIFIERS[spec.model]!.files : MODELS[spec.model]!.files;
  const onnx = spec.precision === "int8" ? files.onnxInt8 : files.onnx;
  if (!onnx) throw new Error(`${spec.model} has no ${spec.precision} build`);
  return { onnx, tokenizer: files.tokenizer, tokenizerConfig: files.tokenizerConfig };
}

async function run(spec: CandidateSpec): Promise<CandidateRun> {
  const backend = backendsFor(detectPlatform()).find((b) => b.id === spec.backend);
  if (!backend) return { spec, ok: false, error: `backend ${spec.backend} is not available on this machine` };
  const files = filesForSpec(spec);
  const paths = { onnx: await ensureFile(files.onnx), tokenizer: await ensureFile(files.tokenizer), tokenizerConfig: await ensureFile(files.tokenizerConfig) };
  const sample = qqpSample(await loadQqp());
  const rssBefore = process.memoryUsage().rss;

  const loadStart = performance.now();
  const single: number[] = [];
  const batch: number[] = [];
  const scores: number[] = [];
  let loadMs: number;
  let batchSize: number;

  if (spec.kind === "embed") {
    const m = MODELS[spec.model]!;
    const enc = await Encoder.load({ ...paths, pooling: m.pooling, maxLength: m.maxLength, executionProviders: backend.executionProviders, fixedLength: backend.fixedLength });
    loadMs = performance.now() - loadStart;
    batchSize = 32;
    for (const p of sample.slice(0, 20)) await enc.embed([p.a]);
    for (const p of sample.slice(0, 200)) {
      const t = performance.now();
      await enc.embed([p.b]);
      single.push(performance.now() - t);
    }
    for (let i = 0; i < 20; i++) {
      const texts = sample.slice(i * batchSize, (i + 1) * batchSize).map((p) => p.a);
      const t = performance.now();
      await enc.embed(texts);
      batch.push(performance.now() - t);
    }
    for (let i = 0; i < sample.length; i += 64) {
      const chunk = sample.slice(i, i + 64);
      const ea = await enc.embed(chunk.map((p) => p.a));
      const eb = await enc.embed(chunk.map((p) => p.b));
      chunk.forEach((_, j) => {
        let s = 0;
        for (let k = 0; k < ea[j]!.length; k++) s += ea[j]![k]! * eb[j]![k]!;
        scores.push(s);
      });
    }
  } else {
    const v = VERIFIERS[spec.model]!;
    const ce = await CrossEncoder.load({
      ...paths,
      maxLength: v.maxLength,
      padTokenId: v.padTokenId,
      scoring: v.scoring,
      executionProviders: backend.executionProviders,
      fixedLength: backend.fixedLength,
    });
    loadMs = performance.now() - loadStart;
    batchSize = 50;
    const pairs = sample.map((p): [string, string] => [p.a, p.b]);
    await ce.score(pairs.slice(0, 50));
    for (const p of pairs.slice(0, 200)) {
      const t = performance.now();
      await ce.score([p]);
      single.push(performance.now() - t);
    }
    for (let i = 0; i < 20; i++) {
      const t = performance.now();
      await ce.score(pairs.slice(i * batchSize, (i + 1) * batchSize));
      batch.push(performance.now() - t);
    }
    for (let i = 0; i < 1000; i += 50) scores.push(...(await ce.score(pairs.slice(i, i + 50))));
  }

  return {
    spec,
    ok: true,
    loadMs,
    single: summarize(single),
    batch: summarize(batch),
    batchSize,
    rssAddedMb: (process.memoryUsage().rss - rssBefore) / 2 ** 20,
    scores,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const spec = JSON.parse(process.argv[2] ?? "{}") as CandidateSpec;
  run(spec)
    .catch((error: unknown): CandidateRun => ({ spec, ok: false, error: error instanceof Error ? error.message : String(error) }))
    .then((result) => {
      // Exit only once the line is written: on macOS a pipe write is asynchronous, and exiting at once cuts the
      // result off after the first 8 KB.
      process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(0));
    });
}

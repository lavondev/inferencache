// Fetches the models and datasets the benchmarks need, into a cache folder outside the repo, and converts them to
// simple local formats. Every file is listed here with its source and expected size, so nothing is fetched by surprise.
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { arch, homedir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { asyncBufferFromFile, asyncBufferFromUrl, parquetReadObjects, type AsyncBuffer } from "hyparquet";
import type { CrossEncoderScoring } from "./models.ts";

export const DATA_DIR = process.env["INFERENCACHE_BENCH_DATA"] ?? join(homedir(), ".cache", "inferencache-bench");

const HF = "https://huggingface.co";
const INT8_VARIANT = arch() === "arm64" ? "onnx/model_qint8_arm64.onnx" : "onnx/model_quint8_avx2.onnx";

export interface RemoteFile {
  url: string;
  /** Path under DATA_DIR. */
  path: string;
  bytes: number;
}

function hfFile(repo: string, file: string, bytes: number, kind: "models" | "datasets" = "models"): RemoteFile {
  const prefix = kind === "datasets" ? `${HF}/datasets/${repo}` : `${HF}/${repo}`;
  return { url: `${prefix}/resolve/main/${file}`, path: join(kind, repo, file), bytes };
}

export interface ModelSpec {
  id: string;
  repo: string;
  /** "mean" for sentence-transformers MiniLM, "cls" for BGE. */
  pooling: "mean" | "cls";
  maxLength: number;
  files: { onnx: RemoteFile; onnxInt8?: RemoteFile; tokenizer: RemoteFile; tokenizerConfig: RemoteFile };
}

// Sizes from the Hugging Face API, checked 2026-12-05 / 2026-12-08.
export const MODELS: Record<string, ModelSpec> = {
  minilm: {
    id: "minilm",
    repo: "sentence-transformers/all-MiniLM-L6-v2",
    pooling: "mean",
    maxLength: 256,
    files: {
      onnx: hfFile("sentence-transformers/all-MiniLM-L6-v2", "onnx/model.onnx", 90_405_214),
      onnxInt8: hfFile("sentence-transformers/all-MiniLM-L6-v2", INT8_VARIANT, arch() === "arm64" ? 23_026_053 : 0),
      tokenizer: hfFile("sentence-transformers/all-MiniLM-L6-v2", "tokenizer.json", 466_247),
      tokenizerConfig: hfFile("sentence-transformers/all-MiniLM-L6-v2", "tokenizer_config.json", 350),
    },
  },
  bge: {
    id: "bge",
    repo: "BAAI/bge-small-en-v1.5",
    pooling: "cls",
    maxLength: 512,
    files: {
      onnx: hfFile("BAAI/bge-small-en-v1.5", "onnx/model.onnx", 133_093_490),
      tokenizer: hfFile("BAAI/bge-small-en-v1.5", "tokenizer.json", 711_396),
      tokenizerConfig: hfFile("BAAI/bge-small-en-v1.5", "tokenizer_config.json", 0),
    },
  },
};

export interface VerifierSpec {
  id: string;
  repo: string;
  maxLength: number;
  padTokenId: number;
  scoring: CrossEncoderScoring;
  /** Whether to evaluate min(score(a,b), score(b,a)) for directional models like NLI. */
  bidirectional: boolean;
  /** Notes on training data / caveats (e.g. relevance-only or QQP overlap). */
  note: string;
  files: { onnx: RemoteFile; onnxInt8: RemoteFile; tokenizer: RemoteFile; tokenizerConfig: RemoteFile };
}

export const VERIFIERS: Record<string, VerifierSpec> = {
  "ms-marco-minilm": {
    id: "ms-marco-minilm",
    repo: "cross-encoder/ms-marco-MiniLM-L6-v2",
    maxLength: 512,
    padTokenId: 0,
    scoring: "binary",
    bidirectional: false,
    note: "Relevance reranker, measured for speed baseline only.",
    files: {
      onnx: hfFile("cross-encoder/ms-marco-MiniLM-L6-v2", "onnx/model.onnx", 91_011_230),
      onnxInt8: hfFile("cross-encoder/ms-marco-MiniLM-L6-v2", INT8_VARIANT, arch() === "arm64" ? 23_200_716 : 0),
      tokenizer: hfFile("cross-encoder/ms-marco-MiniLM-L6-v2", "tokenizer.json", 711_396),
      tokenizerConfig: hfFile("cross-encoder/ms-marco-MiniLM-L6-v2", "tokenizer_config.json", 0),
    },
  },
  "quora-distilroberta": {
    id: "quora-distilroberta",
    repo: "cross-encoder/quora-distilroberta-base",
    maxLength: 512,
    padTokenId: 1,
    scoring: "binary",
    bidirectional: false,
    note: "82M duplicate-question verifier. Caveat: trained on Quora IR split (~67% overlap with QQP validation per semantic-cache-audit); clean on PAWS & Stage 1 edits.",
    files: {
      onnx: hfFile("cross-encoder/quora-distilroberta-base", "onnx/model.onnx", 328_643_805),
      onnxInt8: hfFile("cross-encoder/quora-distilroberta-base", INT8_VARIANT, arch() === "arm64" ? 82_821_511 : 82_821_509),
      tokenizer: hfFile("cross-encoder/quora-distilroberta-base", "tokenizer.json", 3_558_642),
      tokenizerConfig: hfFile("cross-encoder/quora-distilroberta-base", "tokenizer_config.json", 1_335),
    },
  },
  "nli-minilm": {
    id: "nli-minilm",
    repo: "cross-encoder/nli-MiniLM2-L6-H768",
    maxLength: 512,
    padTokenId: 1,
    scoring: "nli-entailment",
    bidirectional: true,
    note: "82M NLI cross-encoder (no QQP training leakage), evaluated with bidirectional entailment min(P(a=>b), P(b=>a)).",
    files: {
      onnx: hfFile("cross-encoder/nli-MiniLM2-L6-H768", "onnx/model.onnx", 328_649_957),
      onnxInt8: hfFile("cross-encoder/nli-MiniLM2-L6-H768", INT8_VARIANT, arch() === "arm64" ? 82_823_065 : 82_823_063),
      tokenizer: hfFile("cross-encoder/nli-MiniLM2-L6-H768", "tokenizer.json", 1_356_048),
      tokenizerConfig: hfFile("cross-encoder/nli-MiniLM2-L6-H768", "tokenizer_config.json", 330),
    },
  },
};

export const CROSS_ENCODER = VERIFIERS["ms-marco-minilm"]!;

export const QQP_VALIDATION = hfFile("nyu-mll/glue", "qqp/validation-00000-of-00001.parquet", 3_729_274, "datasets");
export const PAWS_TEST = hfFile("google-research-datasets/paws", "labeled_final/test-00000-of-00001.parquet", 1_235_128, "datasets");
export const HARD_CASES: RemoteFile = {
  url: "https://raw.githubusercontent.com/AyushKakkar/semantic-cache-audit/main/data/stage1_pairs.csv",
  path: join("datasets", "semantic-cache-audit", "stage1_pairs.csv"),
  bytes: 449_304,
};

/** vCache's LM Arena benchmark is one 6.6 GB file; only these columns are read, about 1.04 GB, by HTTP range requests. */
export const VCACHE_LMARENA = {
  url: `${HF}/datasets/vCache/SemBenchmarkLmArena/resolve/main/train.parquet`,
  columns: ["id", "ID_Set", "prompt", "emb_e5_large_v2"],
  approxBytes: 1_034_000_000,
  out: join("datasets", "vCache", "SemBenchmarkLmArena"),
};

export function localPath(file: RemoteFile): string {
  return join(DATA_DIR, file.path);
}

/** Downloads a file unless a copy of the expected size is already there. Size 0 means unknown: any existing copy counts. */
export async function ensureFile(file: RemoteFile, log: (line: string) => void = () => {}): Promise<string> {
  const dest = localPath(file);
  if (existsSync(dest) && (file.bytes === 0 || statSync(dest).size === file.bytes)) return dest;
  mkdirSync(dirname(dest), { recursive: true });
  log(`downloading ${file.url} (${(file.bytes / 1e6).toFixed(1)} MB)`);
  const res = await fetch(file.url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`download failed: ${res.status} ${file.url}`);
  const tmp = `${dest}.part`;
  await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(tmp));
  const size = statSync(tmp).size;
  if (file.bytes !== 0 && size !== file.bytes) throw new Error(`size mismatch for ${file.url}: expected ${file.bytes}, got ${size}`);
  renameSync(tmp, dest);
  return dest;
}

export interface QqpPair {
  a: string;
  b: string;
  duplicate: boolean;
}

export async function loadQqp(log?: (line: string) => void): Promise<QqpPair[]> {
  const path = await ensureFile(QQP_VALIDATION, log);
  const file = await asyncBufferFromFile(path);
  const rows = (await parquetReadObjects({ file, columns: ["question1", "question2", "label"] })) as Array<{
    question1: string;
    question2: string;
    label: number | bigint;
  }>;
  return rows.map((r) => ({ a: r.question1, b: r.question2, duplicate: Number(r.label) === 1 }));
}

export async function loadPaws(log?: (line: string) => void): Promise<QqpPair[]> {
  const path = await ensureFile(PAWS_TEST, log);
  const file = await asyncBufferFromFile(path);
  const rows = (await parquetReadObjects({ file, columns: ["sentence1", "sentence2", "label"] })) as Array<{
    sentence1: string;
    sentence2: string;
    label: number | bigint;
  }>;
  return rows.map((r) => ({ a: r.sentence1, b: r.sentence2, duplicate: Number(r.label) === 1 }));
}

export interface HardCasePair {
  type: string;
  /** True when the cache should reuse ("hit"), false when it must miss ("miss"). */
  duplicate: boolean;
  a: string;
  b: string;
  source: string;
}

/** Minimal RFC-4180 CSV parser (handles quoted commas and doubled quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export async function loadHardCases(log?: (line: string) => void): Promise<HardCasePair[]> {
  const path = await ensureFile(HARD_CASES, log);
  const rows = parseCsv(readFileSync(path, "utf8"));
  const header = rows[0] ?? [];
  const idx = (name: string): number => header.indexOf(name);
  const iType = idx("type");
  const iExpect = idx("expect");
  const iA = idx("a");
  const iB = idx("b");
  const iSource = idx("source");
  const out: HardCasePair[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]!;
    if (r.length < 4) continue;
    const type = r[iType] ?? "";
    const expect = r[iExpect] ?? "";
    const a = r[iA] ?? "";
    const b = r[iB] ?? "";
    if (!type || !a || !b) continue;
    out.push({ type, duplicate: expect === "hit", a, b, source: r[iSource] ?? "" });
  }
  return out;
}

export interface EmbeddedStream {
  /** Row order as stored in the dataset. */
  ids: number[];
  classes: number[];
  prompts: string[];
  dimensions: number;
  /** Row-major, `ids.length * dimensions` floats. */
  embeddings: Float32Array;
}

/** An embedding stored as numbers or as text like "[0.1, -0.2, ...]" or "[0.1 -0.2 ...]". Null when it has a non-number. */
export function parseVector(value: ArrayLike<number> | string | null | undefined): Float32Array | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return Float32Array.from(value);
  const parts = value.replace(/[[\]]/g, " ").split(/[\s,]+/).filter(Boolean);
  const out = new Float32Array(parts.length);
  for (let i = 0; i < parts.length; i++) {
    const x = Number(parts[i]);
    if (!Number.isFinite(x)) return null;
    out[i] = x;
  }
  return out;
}

/**
 * A remote file read by byte ranges, with every range kept on disk: reading the same columns again, for example after
 * a conversion bug, costs no second download.
 */
async function diskCachedRemote(url: string, dir: string): Promise<AsyncBuffer> {
  mkdirSync(dir, { recursive: true });
  const lengthPath = join(dir, "byte-length");
  const byteLength = existsSync(lengthPath) ? Number(readFileSync(lengthPath, "utf8")) : undefined;
  let remote: AsyncBuffer | null = null;
  const open = async (): Promise<AsyncBuffer> => (remote ??= await asyncBufferFromUrl(byteLength ? { url, byteLength } : { url }));
  const total = byteLength ?? (await open()).byteLength;
  writeFileSync(lengthPath, String(total));
  return {
    byteLength: total,
    async slice(start: number, end: number = total): Promise<ArrayBuffer> {
      const path = join(dir, `bytes-${start}-${end}.bin`);
      if (existsSync(path)) {
        const b = readFileSync(path);
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
      }
      const data = await (await open()).slice(start, end);
      writeFileSync(`${path}.part`, Buffer.from(data));
      renameSync(`${path}.part`, path);
      return data;
    },
  };
}

/**
 * vCache LM Arena with its precomputed E5-large-v2 embeddings, converted once to a flat float32 file. Rows whose
 * embedding is missing or has another length are left out and counted, so the report can say how many.
 */
export async function loadVcacheLmArena(log: (line: string) => void = () => {}): Promise<EmbeddedStream & { skipped: number[]; totalRows: number }> {
  const dir = join(DATA_DIR, VCACHE_LMARENA.out);
  const metaPath = join(dir, "meta.json");
  const embPath = join(dir, "emb_e5_large_v2.f32");
  if (!existsSync(metaPath) || !existsSync(embPath)) {
    log(`reading ${VCACHE_LMARENA.columns.join(", ")} from ${VCACHE_LMARENA.url} (about ${(VCACHE_LMARENA.approxBytes / 1e9).toFixed(2)} GB, kept in ${join(dir, "ranges")})`);
    const file = await diskCachedRemote(VCACHE_LMARENA.url, join(dir, "ranges"));
    const rows = (await parquetReadObjects({ file, columns: VCACHE_LMARENA.columns })) as Array<{
      id: number | bigint;
      ID_Set: number | bigint;
      prompt: string;
      emb_e5_large_v2: ArrayLike<number> | string | null;
    }>;
    // The file stores each embedding as text, a written-out list of numbers, so parse it.
    const vectors = rows.map((r) => parseVector(r.emb_e5_large_v2));
    const lengths = new Map<number, number>();
    for (const v of vectors) {
      const n = v?.length ?? 0;
      lengths.set(n, (lengths.get(n) ?? 0) + 1);
    }
    log(`embedding lengths: ${[...lengths.entries()].sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n} dims × ${c} rows`).join(", ")}`);
    const dimensions = [...lengths.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    const keptIndex = vectors.flatMap((v, i) => (v?.length === dimensions ? [i] : []));
    const kept = keptIndex.map((i) => rows[i]!);
    const skipped = vectors.flatMap((v, i) => (v?.length === dimensions ? [] : [i]));
    const embeddings = new Float32Array(kept.length * dimensions);
    keptIndex.forEach((rowIndex, i) => embeddings.set(vectors[rowIndex]!, i * dimensions));
    writeFileSync(embPath, Buffer.from(embeddings.buffer));
    writeFileSync(
      metaPath,
      JSON.stringify({
        dimensions,
        totalRows: rows.length,
        skipped,
        ids: kept.map((r) => Number(r.id)),
        classes: kept.map((r) => Number(r.ID_Set)),
        prompts: kept.map((r) => r.prompt),
      }),
    );
  }
  const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { dimensions: number; totalRows: number; skipped: number[]; ids: number[]; classes: number[]; prompts: string[] };
  const buf = readFileSync(embPath);
  return { ...meta, embeddings: new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4) };
}

// Runs embedding and cross-encoder models with ONNX Runtime's native Node bindings, on the CPU or through Core ML.
import { readFileSync } from "node:fs";
import { Tokenizer } from "@huggingface/tokenizers";
import * as ort from "onnxruntime-node";

export type ExecutionProviders = ort.InferenceSession.ExecutionProviderConfig[];

/**
 * Opens a model. With a fixed length, the model's batch and sequence dimensions are pinned to 1 and that length, which
 * backends like Core ML need to run most of the graph themselves.
 */
async function openSession(onnx: string, executionProviders: ExecutionProviders, fixedLength: number | undefined): Promise<ort.InferenceSession> {
  const options: ort.InferenceSession.SessionOptions = { executionProviders, graphOptimizationLevel: "all" };
  if (fixedLength) {
    const probe = await ort.InferenceSession.create(onnx, { executionProviders: ["cpu"] });
    const overrides: Record<string, number> = {};
    for (const meta of probe.inputMetadata) {
      const shape = "shape" in meta ? (meta.shape as ReadonlyArray<number | string>) : [];
      if (typeof shape[0] === "string") overrides[shape[0]] = 1;
      if (typeof shape[1] === "string") overrides[shape[1]] = fixedLength;
    }
    await probe.release();
    options.freeDimensionOverrides = overrides;
  }
  return ort.InferenceSession.create(onnx, options);
}

function loadTokenizer(tokenizerPath: string, configPath: string): Tokenizer {
  const config = (() => {
    try {
      return JSON.parse(readFileSync(configPath, "utf8")) as object;
    } catch {
      return {};
    }
  })();
  return new Tokenizer(JSON.parse(readFileSync(tokenizerPath, "utf8")) as object, config);
}

interface Batch {
  feeds: Record<string, ort.Tensor>;
  mask: number[][];
  length: number;
}

/** Pads a batch of encodings to the same length. Over-long inputs keep their start and their final special token. */
function toBatch(
  encodings: Array<{ ids: number[]; attention_mask: number[]; token_type_ids?: number[] }>,
  maxLength: number,
  inputNames: readonly string[],
  padTo?: number,
  padTokenId = 0,
): Batch {
  const clipped = encodings.map((e) => {
    if (e.ids.length <= maxLength) return e;
    const keep = (xs: number[]): number[] => [...xs.slice(0, maxLength - 1), xs.at(-1)!];
    return { ids: keep(e.ids), attention_mask: keep(e.attention_mask), ...(e.token_type_ids ? { token_type_ids: keep(e.token_type_ids) } : {}) };
  });
  const length = padTo ?? Math.max(...clipped.map((e) => e.ids.length));
  const n = clipped.length;
  const ids = new BigInt64Array(n * length);
  const mask = new BigInt64Array(n * length);
  const types = new BigInt64Array(n * length);
  const masks: number[][] = [];
  clipped.forEach((e, row) => {
    const m: number[] = [];
    for (let i = 0; i < length; i++) {
      const present = i < e.ids.length;
      ids[row * length + i] = BigInt(present ? e.ids[i]! : padTokenId);
      mask[row * length + i] = BigInt(present ? e.attention_mask[i]! : 0);
      types[row * length + i] = BigInt(present ? (e.token_type_ids?.[i] ?? 0) : 0);
      m.push(present ? e.attention_mask[i]! : 0);
    }
    masks.push(m);
  });
  const all: Record<string, ort.Tensor> = {
    input_ids: new ort.Tensor("int64", ids, [n, length]),
    attention_mask: new ort.Tensor("int64", mask, [n, length]),
    token_type_ids: new ort.Tensor("int64", types, [n, length]),
  };
  const feeds: Record<string, ort.Tensor> = {};
  for (const name of inputNames) if (all[name]) feeds[name] = all[name];
  return { feeds, mask: masks, length };
}

export class Encoder {
  private readonly session: ort.InferenceSession;
  private readonly tokenizer: Tokenizer;
  private readonly pooling: "mean" | "cls";
  private readonly maxLength: number;
  private readonly fixedLength: number | undefined;

  private constructor(session: ort.InferenceSession, tokenizer: Tokenizer, pooling: "mean" | "cls", maxLength: number, fixedLength: number | undefined) {
    this.session = session;
    this.tokenizer = tokenizer;
    this.pooling = pooling;
    this.maxLength = maxLength;
    this.fixedLength = fixedLength;
  }

  static async load(opts: {
    onnx: string;
    tokenizer: string;
    tokenizerConfig: string;
    pooling: "mean" | "cls";
    maxLength: number;
    executionProviders: ExecutionProviders;
    fixedLength?: number | undefined;
  }): Promise<Encoder> {
    const session = await openSession(opts.onnx, opts.executionProviders, opts.fixedLength);
    const maxLength = opts.fixedLength ? Math.min(opts.maxLength, opts.fixedLength) : opts.maxLength;
    return new Encoder(session, loadTokenizer(opts.tokenizer, opts.tokenizerConfig), opts.pooling, maxLength, opts.fixedLength);
  }

  /** L2-normalised sentence embeddings, so a dot product is the cosine similarity. */
  async embed(texts: string[]): Promise<Float32Array[]> {
    if (this.fixedLength && texts.length > 1) {
      const out: Float32Array[] = [];
      for (const t of texts) out.push(...(await this.embed([t])));
      return out;
    }
    const batch = toBatch(texts.map((t) => this.tokenizer.encode(t, { return_token_type_ids: true })), this.maxLength, this.session.inputNames, this.fixedLength);
    const out = await this.session.run(batch.feeds);
    const hidden = out["last_hidden_state"] ?? out[this.session.outputNames[0]!]!;
    const [n, len, dim] = hidden.dims as [number, number, number];
    const data = hidden.data as Float32Array;
    const result: Float32Array[] = [];
    for (let row = 0; row < n; row++) {
      const v = new Float32Array(dim);
      if (this.pooling === "cls") {
        v.set(data.subarray(row * len * dim, row * len * dim + dim));
      } else {
        let count = 0;
        for (let t = 0; t < len; t++) {
          if (!batch.mask[row]![t]) continue;
          count++;
          const base = (row * len + t) * dim;
          for (let k = 0; k < dim; k++) v[k]! += data[base + k]!;
        }
        for (let k = 0; k < dim; k++) v[k]! /= Math.max(1, count);
      }
      let norm = 0;
      for (let k = 0; k < dim; k++) norm += v[k]! * v[k]!;
      norm = Math.sqrt(norm) || 1;
      for (let k = 0; k < dim; k++) v[k]! /= norm;
      result.push(v);
    }
    return result;
  }
}

export type CrossEncoderScoring = "binary" | "nli-entailment";

export class CrossEncoder {
  private readonly session: ort.InferenceSession;
  private readonly tokenizer: Tokenizer;
  private readonly maxLength: number;
  private readonly fixedLength: number | undefined;
  private readonly padTokenId: number;
  private readonly scoring: CrossEncoderScoring;

  private constructor(
    session: ort.InferenceSession,
    tokenizer: Tokenizer,
    maxLength: number,
    fixedLength: number | undefined,
    padTokenId: number,
    scoring: CrossEncoderScoring,
  ) {
    this.session = session;
    this.tokenizer = tokenizer;
    this.maxLength = maxLength;
    this.fixedLength = fixedLength;
    this.padTokenId = padTokenId;
    this.scoring = scoring;
  }

  static async load(opts: {
    onnx: string;
    tokenizer: string;
    tokenizerConfig: string;
    maxLength: number;
    executionProviders: ExecutionProviders;
    fixedLength?: number | undefined;
    padTokenId?: number | undefined;
    scoring?: CrossEncoderScoring | undefined;
  }): Promise<CrossEncoder> {
    const session = await openSession(opts.onnx, opts.executionProviders, opts.fixedLength);
    const maxLength = opts.fixedLength ? Math.min(opts.maxLength, opts.fixedLength) : opts.maxLength;
    return new CrossEncoder(
      session,
      loadTokenizer(opts.tokenizer, opts.tokenizerConfig),
      maxLength,
      opts.fixedLength,
      opts.padTokenId ?? 0,
      opts.scoring ?? "binary",
    );
  }

  /**
   * One score per pair in 0..1:
   * - "binary": sigmoid of single logit (or logit_pos - logit_neg for 2-class).
   * - "nli-entailment": softmax probability of class 1 (entailment) over [contradiction, entailment, neutral].
   */
  async score(pairs: Array<[string, string]>): Promise<number[]> {
    if (this.fixedLength && pairs.length > 1) {
      const out: number[] = [];
      for (const p of pairs) out.push(...(await this.score([p])));
      return out;
    }
    const batch = toBatch(
      pairs.map(([a, b]) => this.tokenizer.encode(a, { text_pair: b, return_token_type_ids: true })),
      this.maxLength,
      this.session.inputNames,
      this.fixedLength,
      this.padTokenId,
    );
    const out = await this.session.run(batch.feeds);
    const logits = out[this.session.outputNames[0]!]!;
    const data = logits.data as Float32Array;
    const width = (logits.dims[1] as number | undefined) ?? 1;
    const scores: number[] = [];
    for (let row = 0; row < pairs.length; row++) {
      if (this.scoring === "nli-entailment" && width >= 3) {
        const base = row * width;
        const l0 = data[base]!;
        const l1 = data[base + 1]!;
        const l2 = data[base + 2]!;
        const m = Math.max(l0, l1, l2);
        const e0 = Math.exp(l0 - m);
        const e1 = Math.exp(l1 - m);
        const e2 = Math.exp(l2 - m);
        scores.push(e1 / (e0 + e1 + e2));
      } else {
        const z = width === 1 ? data[row]! : data[row * width + width - 1]! - data[row * width]!;
        scores.push(1 / (1 + Math.exp(-z)));
      }
    }
    return scores;
  }

  /** Symmetric check: min(score(a, b), score(b, a)), needed for NLI models where entailment is directional. */
  async scoreBidirectional(pairs: Array<[string, string]>): Promise<number[]> {
    const fwd = await this.score(pairs);
    const rev = await this.score(pairs.map(([a, b]): [string, string] => [b, a]));
    return fwd.map((f, i) => Math.min(f, rev[i]!));
  }
}

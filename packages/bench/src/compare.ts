// Compares every way of running the cache's models on this machine and recommends one. Options run one at a time,
// each in its own process: running them in parallel would make them slow each other down and spoil the timings.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { filesForSpec, qqpSample, type CandidateRun, type CandidateSpec } from "./candidate.ts";
import { loadQqp, MODELS } from "./data.ts";
import { backendsFor, detectPlatform, type Backend, type PlatformInfo } from "./platform.ts";
import { bestAtWrongBudget } from "./policies.ts";

/** Wrong answers allowed among hits when comparing embedding models' accuracy. */
export const WRONG_BUDGET = 0.1;
/** An option counts as giving the same answers as the CPU reference when at least this share of decisions match. */
export const AGREEMENT_FLOOR = 0.99;
/** Options within this many points of the most accurate model count as equally accurate. */
export const ACCURACY_SLACK = 0.01;

export interface Row {
  spec: CandidateSpec;
  label: string;
  hardware: string;
  experimental: boolean;
  downloadMb: number;
  run: CandidateRun;
  /** Embedding models: share of duplicates caught with at most WRONG_BUDGET wrong, at the model's best threshold. */
  accuracy: number | null;
  /** Share of sample pairs where this option makes the same hit/miss call as the same model on CPU at full precision. */
  agreement: number | null;
  meanScoreDiff: number | null;
}

export interface Comparison {
  platform: PlatformInfo;
  embed: Row[];
  verify: Row[];
  recommended: { embed: Row | null; verify: Row | null };
  reasons: { embed: string; verify: string };
}

export function candidates(backends: Backend[]): CandidateSpec[] {
  const out: CandidateSpec[] = [];
  for (const b of backends) {
    for (const model of Object.keys(MODELS)) {
      out.push({ kind: "embed", model, precision: "fp32", backend: b.id });
      if (MODELS[model]!.files.onnxInt8) out.push({ kind: "embed", model, precision: "int8", backend: b.id });
    }
    out.push({ kind: "verify", model: "ms-marco-minilm", precision: "fp32", backend: b.id });
    out.push({ kind: "verify", model: "ms-marco-minilm", precision: "int8", backend: b.id });
  }
  return out;
}

const modelName = (spec: CandidateSpec): string =>
  spec.kind === "verify" ? "ms-marco-MiniLM-L6" : { minilm: "all-MiniLM-L6-v2", bge: "bge-small-en-v1.5" }[spec.model] ?? spec.model;

/** Pure analysis of finished runs, so it can be tested without running models. */
export function analyse(platform: PlatformInfo, backends: Backend[], runs: CandidateRun[], duplicates: boolean[]): Comparison {
  const rows: Row[] = runs.map((run) => {
    const b = backends.find((x) => x.id === run.spec.backend);
    const files = filesForSpec(run.spec);
    const reference = runs.find((r) => r.ok && r.spec.kind === run.spec.kind && r.spec.model === run.spec.model && r.spec.precision === "fp32" && r.spec.backend === "cpu");
    let agreement: number | null = null;
    let meanScoreDiff: number | null = null;
    if (run.ok && run.scores && reference?.scores) {
      const cut = run.spec.kind === "embed" ? 0.8 : 0.5;
      const n = Math.min(run.scores.length, reference.scores.length);
      let same = 0;
      let diff = 0;
      for (let i = 0; i < n; i++) {
        if (run.scores[i]! >= cut === reference.scores[i]! >= cut) same++;
        diff += Math.abs(run.scores[i]! - reference.scores[i]!);
      }
      agreement = same / n;
      meanScoreDiff = diff / n;
    }
    const accuracy =
      run.ok && run.spec.kind === "embed" && run.scores
        ? bestAtWrongBudget(run.scores.map((similarity, i) => ({ similarity, duplicate: duplicates[i]! })), WRONG_BUDGET).duplicatesCaught
        : null;
    return {
      spec: run.spec,
      label: `${modelName(run.spec)} ${run.spec.precision} on ${b?.label ?? run.spec.backend}`,
      hardware: b?.hardware ?? "",
      experimental: b?.experimental ?? false,
      downloadMb: (files.onnx.bytes + files.tokenizer.bytes + files.tokenizerConfig.bytes) / 1e6,
      run,
      accuracy,
      agreement,
      meanScoreDiff,
    };
  });

  const trusted = (r: Row): boolean => r.run.ok && !r.experimental && (r.agreement ?? 0) >= AGREEMENT_FLOOR;
  const embed = rows.filter((r) => r.spec.kind === "embed");
  const verify = rows.filter((r) => r.spec.kind === "verify");

  const okEmbed = embed.filter(trusted);
  const bestAccuracy = Math.max(0, ...okEmbed.map((r) => r.accuracy ?? 0));
  const contenders = okEmbed.filter((r) => (r.accuracy ?? 0) >= bestAccuracy - ACCURACY_SLACK);
  const embedPick = contenders.sort((a, b) => a.run.single!.p50Ms - b.run.single!.p50Ms)[0] ?? null;
  const verifyPick = verify.filter(trusted).sort((a, b) => a.run.single!.p50Ms - b.run.single!.p50Ms)[0] ?? null;

  return {
    platform,
    embed,
    verify,
    recommended: { embed: embedPick, verify: verifyPick },
    reasons: {
      embed: `The fastest option for one question among those within ${ACCURACY_SLACK * 100} point of the most accurate (${(bestAccuracy * 100).toFixed(1)}% of duplicates caught at ≤${WRONG_BUDGET * 100}% wrong) that give the same answers as the CPU reference.`,
      verify: "The fastest option for one candidate pair among those that give the same answers as the CPU reference.",
    },
  };
}

const ms = (x: number | undefined): string => (x === undefined ? "–" : x < 10 ? x.toFixed(2) : x.toFixed(0));
const pct = (x: number | null): string => (x === null ? "–" : `${(100 * x).toFixed(1)}%`);

export function toMarkdown(c: Comparison): string {
  const p = c.platform;
  const lines: string[] = [];
  lines.push(`# Which way to run the models on this machine`);
  lines.push("");
  lines.push(`${p.osName} ${p.osVersion}, ${p.arch}, ${p.cpu} (${p.cores} cores), ${p.memoryGb} GB memory. Backends this ONNX Runtime build has here: ${p.onnxBackends.join(", ")}.`);
  lines.push("");
  const rec = (r: Row | null, why: string): string => (r ? `**${r.label}**: ${ms(r.run.single?.p50Ms)} ms for one, ${r.downloadMb.toFixed(0)} MB download. ${why}` : "No option ran correctly.");
  lines.push(`Recommended for embedding questions: ${rec(c.recommended.embed, c.reasons.embed)}`);
  lines.push("");
  lines.push(`Recommended for the verifier: ${rec(c.recommended.verify, c.reasons.verify)}`);
  lines.push("");
  lines.push("## Embedding (turns each question into a vector)");
  lines.push("");
  lines.push(`| Option | Uses | One question, median / p95 (ms) | 32 at once (ms) | Memory added | Download | Duplicates caught at ≤${WRONG_BUDGET * 100}% wrong | Same calls as CPU |`);
  lines.push("|---|---|---|---|---|---|---|---|");
  for (const r of c.embed) lines.push(row(r, true));
  lines.push("");
  lines.push("## Verifier (checks a candidate match; latency only, this model is not trained for duplicate questions)");
  lines.push("");
  lines.push("| Option | Uses | One pair, median / p95 (ms) | 50 pairs, mean (ms) | Memory added | Download | – | Same calls as CPU |");
  lines.push("|---|---|---|---|---|---|---|---|");
  for (const r of c.verify) lines.push(row(r, false));
  lines.push("");
  lines.push("How to read this:");
  lines.push(`- Speed is measured one option at a time, after a warm-up, on ${200} real Quora questions.`);
  lines.push("- \"Same calls as CPU\" compares hit or miss decisions with the same model at full precision on the CPU. Below 99%, a faster option is changing answers, so it is not recommended.");
  lines.push(`- Accuracy uses ${3000} Quora question pairs, each model at its own best threshold. Quora's labels are noisy, so compare models with each other rather than reading it as an absolute score.`);
  lines.push("- Core ML compiles the model the first time it loads, which is why its load time is longer; later loads use the compiled copy.");
  lines.push("- The fixed-size Core ML option runs one input at a time, padded or cut to 128 tokens, so its \"at once\" time is a loop, and long inputs lose their end.");
  lines.push("- Experimental backends are measured but never recommended.");
  return lines.join("\n");
}

function row(r: Row, embed: boolean): string {
  if (!r.run.ok) return `| ${r.label} | ${r.hardware} | failed: ${(r.run.error ?? "").replace(/\|/g, "/").slice(0, 120)} | | | | | |`;
  const mark = r.experimental ? " (experimental)" : "";
  return `| ${r.label}${mark} | ${r.hardware} | ${ms(r.run.single?.p50Ms)} / ${ms(r.run.single?.p95Ms)} | ${ms(r.run.batch?.meanMs)} | ${r.run.rssAddedMb?.toFixed(0) ?? "–"} MB | ${r.downloadMb.toFixed(0)} MB | ${embed ? pct(r.accuracy) : "–"} | ${pct(r.agreement)} |`;
}

/** Runs every option on this machine, one after another. */
export async function runComparison(log: (line: string) => void = () => {}): Promise<Comparison> {
  const platform = detectPlatform();
  const backends = backendsFor(platform);
  const specs = candidates(backends);
  const script = fileURLToPath(new URL("./candidate.ts", import.meta.url));
  const runs: CandidateRun[] = [];
  for (const [i, spec] of specs.entries()) {
    log(`[${i + 1}/${specs.length}] ${spec.kind} ${spec.model} ${spec.precision} on ${spec.backend}`);
    try {
      const out = execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", script, JSON.stringify(spec)], {
        encoding: "utf8",
        maxBuffer: 64 * 2 ** 20,
        // bge-small on the CPU needs more than 15 minutes when other work is using the cores.
        timeout: 30 * 60_000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      runs.push(JSON.parse(out.trim().split("\n").at(-1)!) as CandidateRun);
    } catch (error) {
      runs.push({ spec, ok: false, error: `crashed or timed out: ${String(error).slice(0, 200)}` });
    }
  }
  const duplicates = qqpSample(await loadQqp()).map((p) => p.duplicate);
  return analyse(platform, backends, runs, duplicates);
}

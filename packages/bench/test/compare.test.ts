import { describe, expect, it } from "vitest";
import type { CandidateRun, CandidateSpec } from "../src/candidate.ts";
import { analyse, candidates, toMarkdown } from "../src/compare.ts";
import { backendsFor, type PlatformInfo } from "../src/platform.ts";
import { bestAtWrongBudget } from "../src/policies.ts";

const mac: PlatformInfo = { os: "darwin", osName: "macOS", osVersion: "26.2", arch: "arm64", cpu: "Apple M3 Pro", cores: 12, memoryGb: 18, onnxBackends: ["cpu", "webgpu", "coreml"] };
const linux: PlatformInfo = { ...mac, os: "linux", osName: "Linux", osVersion: "6.8", arch: "x64", cpu: "x86", onnxBackends: ["cpu"] };
const windows: PlatformInfo = { ...mac, os: "win32", osName: "Windows", osVersion: "10", arch: "x64", onnxBackends: ["cpu", "dml", "webgpu"] };

describe("backendsFor", () => {
  it("offers Core ML on a Mac, CPU first", () => {
    expect(backendsFor(mac).map((b) => b.id)).toEqual(["cpu", "coreml", "coreml-gpu", "coreml-fixed", "webgpu"]);
  });
  it("offers only what the OS has", () => {
    expect(backendsFor(linux).map((b) => b.id)).toEqual(["cpu"]);
    expect(backendsFor(windows).map((b) => b.id)).toEqual(["cpu", "directml", "webgpu"]);
  });
  it("marks WebGPU experimental", () => {
    expect(backendsFor(mac).find((b) => b.id === "webgpu")?.experimental).toBe(true);
  });
});

describe("bestAtWrongBudget", () => {
  it("finds the threshold that catches the most duplicates within the budget", () => {
    const pairs = [
      { similarity: 0.99, duplicate: true },
      { similarity: 0.95, duplicate: true },
      { similarity: 0.9, duplicate: false },
      { similarity: 0.85, duplicate: true },
      { similarity: 0.8, duplicate: true },
      { similarity: 0.5, duplicate: false },
    ];
    // At 0.80: 5 hits, 1 wrong (20%). At 0.95: 2 hits, 0 wrong.
    expect(bestAtWrongBudget(pairs, 0.2)).toMatchObject({ threshold: 0.8, duplicatesCaught: 1 });
    expect(bestAtWrongBudget(pairs, 0.1)).toMatchObject({ threshold: 0.95, duplicatesCaught: 0.5 });
  });
  it("never cuts between equal similarities", () => {
    const pairs = [
      { similarity: 0.9, duplicate: true },
      { similarity: 0.9, duplicate: false },
    ];
    expect(bestAtWrongBudget(pairs, 0.1).threshold).toBeNull();
  });
});

describe("analyse", () => {
  const duplicates = [true, true, false, false];
  const run = (spec: Partial<CandidateSpec>, p50: number, scores: number[], ok = true): CandidateRun => ({
    spec: { kind: "embed", model: "minilm", precision: "fp32", backend: "cpu", ...spec },
    ok,
    ...(ok ? {} : { error: "boom" }),
    single: { n: 1, meanMs: p50, p50Ms: p50, p95Ms: p50, p99Ms: p50 },
    batch: { n: 1, meanMs: p50 * 10, p50Ms: p50 * 10, p95Ms: p50 * 10, p99Ms: p50 * 10 },
    rssAddedMb: 100,
    scores,
  });
  const good = [0.95, 0.9, 0.3, 0.2];

  it("recommends the fastest option that matches the CPU reference and is as accurate", () => {
    const runs = [
      run({}, 3, good),
      run({ precision: "int8" }, 1.5, good),
      run({ backend: "coreml" }, 1, [0.95, 0.3, 0.9, 0.2]), // fast, but changes answers
      run({ backend: "webgpu" }, 0.5, good), // fastest, but experimental
      run({ model: "bge" }, 2, good),
    ];
    const c = analyse(mac, backendsFor(mac), runs, duplicates);
    expect(c.recommended.embed?.spec).toMatchObject({ model: "minilm", precision: "int8", backend: "cpu" });
    expect(c.embed.find((r) => r.spec.backend === "coreml")?.agreement).toBe(0.5);
  });

  it("prefers a slower model when it is clearly more accurate", () => {
    const runs = [run({}, 1, [0.95, 0.3, 0.9, 0.2]), run({ model: "bge" }, 3, good)];
    const c = analyse(mac, backendsFor(mac), runs, duplicates);
    expect(c.recommended.embed?.spec.model).toBe("bge");
  });

  it("shows failures in the table instead of dropping them", () => {
    const runs = [run({}, 3, good), run({ backend: "coreml" }, 0, [], false)];
    const md = toMarkdown(analyse(mac, backendsFor(mac), runs, duplicates));
    expect(md).toContain("failed: boom");
    expect(md).toContain("Recommended for embedding questions: **all-MiniLM-L6-v2 fp32 on CPU**");
  });

  it("lists every model, precision and backend combination", () => {
    const specs = candidates(backendsFor(linux));
    expect(specs).toHaveLength(5);
    expect(candidates(backendsFor(mac))).toHaveLength(25);
  });
});

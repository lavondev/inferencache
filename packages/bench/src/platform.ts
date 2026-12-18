// Which ways of running a model exist on this machine. ONNX Runtime reports the backends its build includes for the
// current OS (Core ML and WebGPU on macOS, CUDA on Linux, DirectML on Windows, CPU everywhere); this file turns that
// into the options the comparison tries.
import { cpus, platform, release, totalmem, arch } from "node:os";
import { execFileSync } from "node:child_process";
import * as ort from "onnxruntime-node";

export interface PlatformInfo {
  os: string;
  osName: string;
  osVersion: string;
  arch: string;
  cpu: string;
  cores: number;
  memoryGb: number;
  /** Backends this ONNX Runtime build includes for this OS, as it reports them. */
  onnxBackends: string[];
}

export interface Backend {
  id: string;
  /** Plain-language name for the comparison table. */
  label: string;
  /** Which hardware it uses, in plain words. */
  hardware: string;
  executionProviders: ort.InferenceSession.ExecutionProviderConfig[];
  /** Still marked experimental by ONNX Runtime, or known to be rough in Node. */
  experimental: boolean;
  /** Run every input padded or cut to this many tokens, one at a time, so the backend sees one fixed shape. */
  fixedLength?: number;
}

function macVersion(): string {
  try {
    return execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim();
  } catch {
    return release();
  }
}

export function detectPlatform(): PlatformInfo {
  const os = platform();
  const backends = (ort as unknown as { listSupportedBackends?: () => Array<{ name: string }> }).listSupportedBackends?.() ?? [{ name: "cpu" }];
  return {
    os,
    osName: { darwin: "macOS", linux: "Linux", win32: "Windows" }[os as "darwin" | "linux" | "win32"] ?? os,
    osVersion: os === "darwin" ? macVersion() : release(),
    arch: arch(),
    cpu: cpus()[0]?.model.trim() ?? "unknown",
    cores: cpus().length,
    memoryGb: Math.round(totalmem() / 2 ** 30),
    onnxBackends: backends.map((b) => b.name),
  };
}

// Core ML flags from ONNX Runtime's coreml_provider_factory.h.
const COREML_ONLY_STATIC_SHAPES = 0x008;
const COREML_CREATE_MLPROGRAM = 0x010;
const COREML_USE_CPU_AND_GPU = 0x020;

/** The options worth comparing on this machine. CPU is always first: it is the reference the others are checked against. */
export function backendsFor(info: PlatformInfo): Backend[] {
  const has = (name: string): boolean => info.onnxBackends.includes(name);
  const out: Backend[] = [{ id: "cpu", label: "CPU", hardware: `${info.cores}-core CPU`, executionProviders: ["cpu"], experimental: false }];
  if (info.os === "darwin" && has("coreml")) {
    out.push({
      id: "coreml",
      label: "Core ML (any unit)",
      hardware: "Core ML picks CPU, GPU or Neural Engine per layer",
      executionProviders: [{ name: "coreml", coreMlFlags: COREML_CREATE_MLPROGRAM }, "cpu"],
      experimental: false,
    });
    out.push({
      id: "coreml-gpu",
      label: "Core ML (GPU, Metal)",
      hardware: "Apple GPU through Metal, CPU for the rest",
      executionProviders: [{ name: "coreml", coreMlFlags: COREML_CREATE_MLPROGRAM | COREML_USE_CPU_AND_GPU }, "cpu"],
      experimental: false,
    });
    // Core ML handles fixed shapes far better than changing ones; inputs past 128 tokens are cut.
    out.push({
      id: "coreml-fixed",
      label: "Core ML (fixed 128 tokens)",
      hardware: "Core ML on one fixed input size, CPU for the rest",
      executionProviders: [{ name: "coreml", coreMlFlags: COREML_CREATE_MLPROGRAM | COREML_ONLY_STATIC_SHAPES }, "cpu"],
      experimental: false,
      fixedLength: 128,
    });
  }
  if (has("cuda")) out.push({ id: "cuda", label: "CUDA", hardware: "NVIDIA GPU", executionProviders: ["cuda", "cpu"], experimental: false });
  if (has("dml")) out.push({ id: "directml", label: "DirectML", hardware: "Windows GPU through DirectML", executionProviders: ["dml", "cpu"], experimental: false });
  if (has("webgpu")) out.push({ id: "webgpu", label: "WebGPU", hardware: `GPU through WebGPU${info.os === "darwin" ? " (Metal)" : ""}`, executionProviders: ["webgpu", "cpu"], experimental: true });
  return out;
}

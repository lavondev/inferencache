# Which way to run the models on this machine

macOS 26.2, arm64, Apple M3 Pro (12 cores), 18 GB memory. Backends this ONNX Runtime build has here: cpu, webgpu, coreml.

Recommended for embedding questions: **all-MiniLM-L6-v2 fp32 on CPU**: 3.53 ms for one, 91 MB download. The fastest option for one question among those within 1 point of the most accurate (10.3% of duplicates caught at ≤10% wrong) that give the same answers as the CPU reference.

Recommended for the verifier: **ms-marco-MiniLM-L6 int8 on CPU**: 1.12 ms for one, 24 MB download. The fastest option for 50 candidate pairs among those that give the same answers as the CPU reference.

## Embedding (turns each question into a vector)

| Option | Uses | One question, median / p95 (ms) | 32 at once (ms) | Memory added | Download | Duplicates caught at ≤10% wrong | Same calls as CPU |
|---|---|---|---|---|---|---|---|
| all-MiniLM-L6-v2 fp32 on CPU | 12-core CPU | 3.53 / 26 | 981 | 287 MB | 91 MB | 10.3% | 100.0% |
| all-MiniLM-L6-v2 int8 on CPU | 12-core CPU | 2.07 / 4.92 | 84 | 362 MB | 23 MB | 8.9% | 97.7% |
| bge-small-en-v1.5 fp32 on CPU | 12-core CPU | failed: crashed or timed out: Error: spawnSync /opt/homebrew/Cellar/node/23.6.1/bin/node ETIMEDOUT | | | | | |
| all-MiniLM-L6-v2 fp32 on Core ML (any unit) | Core ML picks CPU, GPU or Neural Engine per layer | 70 / 75 | 248 | 2991 MB | 91 MB | 10.3% | 100.0% |
| all-MiniLM-L6-v2 int8 on Core ML (any unit) | Core ML picks CPU, GPU or Neural Engine per layer | 215 / 231 | 456 | 4147 MB | 23 MB | 9.2% | 97.6% |
| bge-small-en-v1.5 fp32 on Core ML (any unit) | Core ML picks CPU, GPU or Neural Engine per layer | failed: crashed or timed out: Error: spawnSync /opt/homebrew/Cellar/node/23.6.1/bin/node ETIMEDOUT | | | | | |
| all-MiniLM-L6-v2 fp32 on Core ML (GPU, Metal) | Apple GPU through Metal, CPU for the rest | 70 / 75 | 224 | 3580 MB | 91 MB | 10.3% | 100.0% |
| all-MiniLM-L6-v2 int8 on Core ML (GPU, Metal) | Apple GPU through Metal, CPU for the rest | 213 / 234 | 413 | 4644 MB | 23 MB | 9.2% | 97.6% |
| bge-small-en-v1.5 fp32 on Core ML (GPU, Metal) | Apple GPU through Metal, CPU for the rest | 853 / 944 | 518 | 5533 MB | 134 MB | 21.0% | – |
| all-MiniLM-L6-v2 fp32 on Core ML (fixed 128 tokens) | Core ML on one fixed input size, CPU for the rest | 19 / 24 | 636 | 171 MB | 91 MB | 10.3% | 100.0% |
| all-MiniLM-L6-v2 int8 on Core ML (fixed 128 tokens) | Core ML on one fixed input size, CPU for the rest | 17 / 20 | 558 | 139 MB | 23 MB | 8.3% | 98.0% |
| bge-small-en-v1.5 fp32 on Core ML (fixed 128 tokens) | Core ML on one fixed input size, CPU for the rest | 37 / 47 | 1276 | 210 MB | 134 MB | 21.0% | – |
| all-MiniLM-L6-v2 fp32 on WebGPU (experimental) | GPU through WebGPU (Metal) | 6.76 / 8.14 | 67 | 372 MB | 91 MB | 10.3% | 100.0% |
| all-MiniLM-L6-v2 int8 on WebGPU (experimental) | GPU through WebGPU (Metal) | 38 / 47 | 189 | 210 MB | 23 MB | 9.2% | 97.9% |
| bge-small-en-v1.5 fp32 on WebGPU (experimental) | GPU through WebGPU (Metal) | 10 / 13 | 137 | 459 MB | 134 MB | 21.0% | – |

## Verifier (checks a candidate match; latency only, this model is not trained for duplicate questions)

| Option | Uses | One pair, median / p95 (ms) | 50 pairs, mean (ms) | Memory added | Download | – | Same calls as CPU |
|---|---|---|---|---|---|---|---|
| ms-marco-MiniLM-L6 fp32 on CPU | 12-core CPU | 1.79 / 3.42 | 168 | 364 MB | 92 MB | – | 100.0% |
| ms-marco-MiniLM-L6 int8 on CPU | 12-core CPU | 1.12 / 2.07 | 70 | 292 MB | 24 MB | – | 99.5% |
| ms-marco-MiniLM-L6 fp32 on Core ML (any unit) | Core ML picks CPU, GPU or Neural Engine per layer | 69 / 75 | 13206 | 4525 MB | 92 MB | – | 100.0% |
| ms-marco-MiniLM-L6 int8 on Core ML (any unit) | Core ML picks CPU, GPU or Neural Engine per layer | 217 / 280 | 921 | 6041 MB | 24 MB | – | 99.5% |
| ms-marco-MiniLM-L6 fp32 on Core ML (GPU, Metal) | Apple GPU through Metal, CPU for the rest | 71 / 78 | 587 | 4518 MB | 92 MB | – | 100.0% |
| ms-marco-MiniLM-L6 int8 on Core ML (GPU, Metal) | Apple GPU through Metal, CPU for the rest | 558 / 588 | 1910 | 6566 MB | 24 MB | – | 99.5% |
| ms-marco-MiniLM-L6 fp32 on Core ML (fixed 128 tokens) | Core ML on one fixed input size, CPU for the rest | 20 / 40 | 1116 | 117 MB | 92 MB | – | 100.0% |
| ms-marco-MiniLM-L6 int8 on Core ML (fixed 128 tokens) | Core ML on one fixed input size, CPU for the rest | 20 / 24 | 1070 | 57 MB | 24 MB | – | 99.5% |
| ms-marco-MiniLM-L6 fp32 on WebGPU (experimental) | GPU through WebGPU (Metal) | 7.01 / 8.33 | 230 | 276 MB | 92 MB | – | 100.0% |
| ms-marco-MiniLM-L6 int8 on WebGPU (experimental) | GPU through WebGPU (Metal) | 43 / 53 | 475 | 139 MB | 24 MB | – | 99.4% |

How to read this:
- Speed is measured one option at a time, after a warm-up, on 200 real Quora questions.
- "Same calls as CPU" compares hit or miss decisions with the same model at full precision on the CPU. Below 99%, a faster option is changing answers, so it is not recommended.
- Accuracy uses 3000 Quora question pairs, each model at its own best threshold. Quora's labels are noisy, so compare models with each other rather than reading it as an absolute score.
- Core ML compiles the model the first time it loads, which is why its load time is longer; later loads use the compiled copy.
- The fixed-size Core ML option runs one input at a time, padded or cut to 128 tokens, so its "at once" time is a loop, and long inputs lose their end.
- Experimental backends are measured but never recommended.

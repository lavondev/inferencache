# @inferencache/bench

Reproducible benchmark harness for measuring local embedding/verifier latency, HNSW recall, and semantic-cache accuracy.

It has two jobs:

- **Choose how to run the models on each machine.** `compare` finds every way to run them on this OS, tries each one, and recommends one.
- **Check that the harness counts hits and wrong answers the way published work does.** It does this by reproducing published numbers before it measures anything new.

## Commands

```bash
npm run bench -w @inferencache/bench -- <command>
```

| Command | What it does | Downloads |
| --- | --- | --- |
| `list` | Shows every file the other commands download, with its size and source | none |
| `fetch` | Downloads all of them | about 1.4 GB |
| `compare` | Runs every model on every backend this machine has, one at a time, and recommends one. It writes `results/compare-<os>-<arch>.md` | the models, about 365 MB |
| `vectors` | Measures HNSW search speed and recall on synthetic vectors | none |
| `qqp` | Reproduces the semantic-cache-audit's Quora numbers (MiniLM, BGE-small, threshold 0.80) | models and QQP |
| `vcache` | Replays vCache's LM Arena benchmark with static thresholds, for Table 3 | 1.03 GB of one dataset's columns |
| `hardcases` | Evaluates cosine thresholds and cross-encoder verifiers on 2,902 adversarial traps, PAWS, and QQP | models, hard-case pairs, PAWS, QQP |

Downloads go to `~/.cache/inferencache-bench`, which you can change with `INFERENCACHE_BENCH_DATA`. They are kept outside the repo. The vCache file is read by byte range, and each range is saved on disk, so a re-run doesn't download it again.

## How `compare` decides

1. **Options.** It asks ONNX Runtime which backends this OS has:
   - macOS: CPU, Core ML and WebGPU
   - Linux: CPU, plus CUDA when it is installed
   - Windows: CPU, DirectML and WebGPU

   On a Mac it also tries Core ML with a fixed input size, which Core ML handles better than inputs of changing length.
2. **One at a time.** Each model, precision and backend runs on its own in a separate process. Options never run in parallel, because they would slow each other down and the timings would be wrong.
3. **Measurements.** Each option gets:
   - speed for one input (what the proxy needs per request) and for a batch
   - memory added
   - download size
   - accuracy: duplicates caught on 3,000 Quora pairs, with no more than 10% of hits wrong
   - whether it makes the same hit or miss calls as the same model at full precision on the CPU
4. **Recommendation.** It picks the fastest option that matches the CPU's calls on at least 99% of pairs and is within 1 point of the most accurate model. Experimental backends appear in the table but are never recommended.

## Published numbers it checks against

See `src/targets.ts`. In short:

- **Audit, Quora at 0.80** (`qqp`):
  - MiniLM: 41% hits, 32% of hits wrong, 77% of duplicates caught
  - BGE-small: 58% hits, 40% wrong, 94% caught
- **vCache Table 3, static threshold** (`vcache`): 0.99 → 2.5% error, 37% hits; 0.98 → 4.1%, 53%; 0.97 → 5.2%, 67%.
- **HNSW at about 500K vectors:** 0.52 ms median, 0.989 recall.
- **MiniLM cross-encoder, 50 pairs:** 17 ms mean.

The cross-encoder in `compare` is a relevance model, `ms-marco-MiniLM-L6-v2`, and it is measured for speed only. The verifier the cache will use has to be trained for "same answer or not", and that comes in a later step.

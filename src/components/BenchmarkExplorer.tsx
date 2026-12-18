"use client";

import { useState } from "react";
import { SegmentedControl, type SegOption } from "./ui/InferencacheUI";

type TabId = "sweep" | "traps" | "latency";
type ModelId = "minilm" | "bge";

interface SweepPoint {
  threshold: number;
  hitRate: number;
  wrongAmongHits: number;
  duplicatesCaught: number;
}

/* Real measured values from packages/bench/results/dashboard/quora_sweep.json (40,430 Quora QQP pairs, M3 Pro) */
const QQP_SWEEP: Record<ModelId, { label: string; rows: readonly SweepPoint[] }> = {
  minilm: {
    label: "all-MiniLM-L6-v2",
    rows: [
      { threshold: 0.7, hitRate: 57.6, wrongAmongHits: 40.2, duplicatesCaught: 93.6 },
      { threshold: 0.75, hitRate: 50.3, wrongAmongHits: 36.2, duplicatesCaught: 87.2 },
      { threshold: 0.8, hitRate: 41.4, wrongAmongHits: 31.7, duplicatesCaught: 76.7 },
      { threshold: 0.85, hitRate: 30.9, wrongAmongHits: 26.6, duplicatesCaught: 61.5 },
      { threshold: 0.9, hitRate: 19.6, wrongAmongHits: 20.8, duplicatesCaught: 42.1 },
      { threshold: 0.95, hitRate: 8.8, wrongAmongHits: 13.6, duplicatesCaught: 20.7 },
      { threshold: 0.97, hitRate: 4.9, wrongAmongHits: 10.5, duplicatesCaught: 11.9 },
      { threshold: 0.98, hitRate: 3.1, wrongAmongHits: 7.9, duplicatesCaught: 7.7 },
      { threshold: 0.99, hitRate: 1.5, wrongAmongHits: 8.3, duplicatesCaught: 3.7 },
    ],
  },
  bge: {
    label: "bge-small-en-v1.5",
    rows: [
      { threshold: 0.7, hitRate: 75.7, wrongAmongHits: 51.5, duplicatesCaught: 99.7 },
      { threshold: 0.75, hitRate: 67.7, wrongAmongHits: 46.5, duplicatesCaught: 98.4 },
      { threshold: 0.8, hitRate: 57.6, wrongAmongHits: 40.2, duplicatesCaught: 93.5 },
      { threshold: 0.85, hitRate: 44.0, wrongAmongHits: 32.9, duplicatesCaught: 80.2 },
      { threshold: 0.9, hitRate: 27.9, wrongAmongHits: 23.9, duplicatesCaught: 57.8 },
      { threshold: 0.95, hitRate: 12.4, wrongAmongHits: 13.7, duplicatesCaught: 29.1 },
      { threshold: 0.97, hitRate: 7.1, wrongAmongHits: 8.9, duplicatesCaught: 17.5 },
      { threshold: 0.98, hitRate: 4.7, wrongAmongHits: 7.1, duplicatesCaught: 11.9 },
      { threshold: 0.99, hitRate: 2.4, wrongAmongHits: 6.2, duplicatesCaught: 6.2 },
    ],
  },
};

const COMPARE_ROWS = [
  { label: "MiniLM @ 0.80", sub: "Quora QQP (41.4% hits)", wrongPct: 31.7, best: false },
  { label: "RedisVL default", sub: "LM Arena 63K (cos >= 0.90)", wrongPct: 10.1, best: false },
  { label: "Static 0.99 cutoff", sub: "LM Arena 63K (34.8% hits)", wrongPct: 7.8, best: false },
  { label: "Per-entry bound d=0.02", sub: "LM Arena 63K (0.04% overall)", wrongPct: 0.8, best: true },
];

const TRAP_ROWS = [
  { type: "Number change", example: '"iPhone 6" -> "iPhone 3"', minilm080: "97.7%", minilm099: "14.0%", nli: "1.7%", quora: "9.3%" },
  { type: "Unit swap", example: '"5 months" -> "5 years"', minilm080: "100.0%", minilm099: "18.7%", nli: "14.0%", quora: "32.7%" },
  { type: "Negation", example: '"is boring" -> "isn\'t boring"', minilm080: "100.0%", minilm099: "13.7%", nli: "5.7%", quora: "17.0%" },
  { type: "Role swap", example: '"Philippines to US" -> "US to Philippines"', minilm080: "100.0%", minilm099: "95.6%", nli: "86.8%", quora: "35.8%" },
  { type: "Entity swap", example: '"in India" -> "in Nepal"', minilm080: "50.0%", minilm099: "0.3%", nli: "0.0%", quora: "1.3%" },
  { type: "Antonym", example: '"best books" -> "worst books"', minilm080: "96.3%", minilm099: "5.3%", nli: "2.7%", quora: "10.7%" },
  { type: "Harmless reword (should HIT)", example: '"How do I" -> "How can I"', minilm080: "100.0%", minilm099: "92.3%", nli: "95.0%", quora: "100.0%", positive: true },
];

const LATENCY_ROWS = [
  { component: "Embedding (recommended)", option: "all-MiniLM-L6-v2 fp32 on CPU", p50: "3.53 ms", p95: "26.0 ms", detail: "10.3% QQP recall at <=10% wrong, 100% CPU agreement, 91 MB" },
  { component: "Embedding (int8 CPU)", option: "all-MiniLM-L6-v2 int8 on CPU", p50: "2.07 ms", p95: "4.92 ms", detail: "8.9% QQP recall, 97.7% CPU agreement (below 99% gate), 23 MB" },
  { component: "Embedding (WebGPU exp.)", option: "bge-small-en-v1.5 fp32 on WebGPU", p50: "10.0 ms", p95: "13.0 ms", detail: "21.0% QQP recall at <=10% wrong (2x MiniLM), 134 MB; fp32 CPU timed out" },
  { component: "Vector search (500K x 384)", option: "USearch HNSW (clustered, f32)", p50: "0.34 ms", p95: "0.56 ms", detail: "0.995 recall@1; 275x faster than 1-thread brute force (93.9 ms)" },
  { component: "Verifier (speed baseline)", option: "ms-marco-MiniLM-L6 int8 CPU", p50: "1.12 ms", p95: "2.07 ms", detail: "99.5% CPU agreement, 24 MB (relevance model, latency only)" },
  { component: "Verifier (82M trained)", option: "quora-distilroberta-base int8", p50: "3.51 ms", p95: "6.20 ms", detail: "83 MB; ~67% QQP training overlap, 54.6% wrong on PAWS" },
  { component: "Verifier (82M NLI bidir)", option: "nli-MiniLM2-L6-H768 int8 CPU", p50: "10.2 ms", p95: "17.9 ms", detail: "83 MB; zero QQP overlap, 2 forward passes per candidate" },
  { component: "Embedding (rejected)", option: "Core ML (Neural Engine / Metal)", p50: "19-70 ms", p95: "24-75 ms", detail: "7-20x slower than CPU and 171 MB-3.6 GB RSS on macOS arm64" },
];

const TAB_OPTIONS: readonly SegOption<TabId>[] = [
  { id: "sweep", label: "QQP sweep" },
  { id: "traps", label: "Evil-twin traps" },
  { id: "latency", label: "Local speed" },
];

const MODEL_OPTIONS: readonly SegOption<ModelId>[] = [
  { id: "minilm", label: "MiniLM-L6" },
  { id: "bge", label: "BGE-small" },
];

export function BenchmarkExplorer() {
  const [tab, setTab] = useState<TabId>("sweep");
  const [model, setModel] = useState<ModelId>("minilm");
  const [idx, setIdx] = useState<number>(2); // 0.80 default

  const sweep = QQP_SWEEP[model];
  const point = sweep.rows[idx] ?? sweep.rows[2];

  const W = 460;
  const H = 196;
  const PAD_L = 34;
  const PAD_R = 16;
  const PAD_T = 14;
  const PAD_B = 26;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const xAt = (i: number) => PAD_L + (i / (sweep.rows.length - 1)) * plotW;
  const yAt = (pct: number) => PAD_T + (1 - pct / 100) * plotH;

  const hitPath = sweep.rows.map((r, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(r.hitRate).toFixed(1)}`).join(" ");
  const wrongPath = sweep.rows.map((r, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(r.wrongAmongHits).toFixed(1)}`).join(" ");
  const wrongArea = `${wrongPath} L${xAt(sweep.rows.length - 1).toFixed(1)},${(PAD_T + plotH).toFixed(1)} L${xAt(0).toFixed(1)},${(PAD_T + plotH).toFixed(1)} Z`;

  return (
    <div className="ic-panel overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4 sm:px-6">
        <SegmentedControl
          options={TAB_OPTIONS}
          value={tab}
          onChange={setTab}
          ariaLabel="Benchmark views"
          idPrefix="bench-view"
        />

        <code className="max-w-full overflow-x-auto font-mono text-[12px] text-ink-3">
          $ npm run bench -w @inferencache/bench -- {tab === "sweep" ? "qqp" : tab === "traps" ? "hardcases" : "compare"}
        </code>
      </div>

      {/* TAB 1: Interactive QQP Threshold Sweep */}
      {tab === "sweep" && (
        <div
          id="bench-view-panel-sweep"
          role="tabpanel"
          aria-labelledby="bench-view-tab-sweep"
          className="soft-swap grid lg:grid-cols-[1.15fr_0.85fr]"
        >
          <div className="min-w-0 border-b border-line p-5 sm:p-7 lg:border-r lg:border-b-0">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-ink">
                  Drag the global cosine cutoff
                </h2>
                <p className="text-[12.5px] text-ink-3">
                  40,430 Quora QQP pairs
                </p>
              </div>
              <SegmentedControl
                options={MODEL_OPTIONS}
                value={model}
                onChange={setModel}
                ariaLabel="Embedding model"
                size="sm"
                mode="radiogroup"
              />
            </div>

            {/* Unboxed hairline-separated KPI strip */}
            <div className="mt-5 grid grid-cols-3 divide-x divide-line border-t border-b border-line">
              <div className="py-3 pr-2 sm:py-3.5 sm:pr-4">
                <div className="text-[11px] text-ink-3 sm:text-[11.5px]">Cosine cutoff</div>
                <div className="mt-1 font-mono text-[19px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-ink sm:text-[26px]">
                  {point.threshold.toFixed(2)}
                </div>
              </div>
              <div className="px-2.5 py-3 sm:px-4 sm:py-3.5">
                <div className="text-[11px] text-ink-3 sm:text-[11.5px]">Wrong hits</div>
                <div className="mt-1 font-mono text-[19px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-ink sm:text-[26px]">
                  {point.wrongAmongHits.toFixed(1)}%
                </div>
              </div>
              <div className="py-3 pl-2.5 sm:py-3.5 sm:pl-4">
                <div className="text-[11px] text-ink-3 sm:text-[11.5px]">Hit rate</div>
                <div className="mt-1 font-mono text-[19px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-ink sm:text-[26px]">
                  {point.hitRate.toFixed(1)}%
                </div>
              </div>
            </div>

            <div className="mt-5">
              <label className="sr-only" htmlFor="qqp-threshold-slider">
                Cosine similarity threshold
              </label>
              <input
                id="qqp-threshold-slider"
                type="range"
                min={0}
                max={sweep.rows.length - 1}
                step={1}
                value={idx}
                onChange={(e) => setIdx(Number(e.target.value))}
                className="ic-slider"
              />
              <div className="mt-1.5 flex justify-between gap-1 overflow-x-auto font-mono text-[11px] tabular-nums text-ink-3 [scrollbar-width:none]">
                {sweep.rows.map((r, i) => (
                  <button
                    key={r.threshold}
                    type="button"
                    aria-pressed={i === idx}
                    onClick={() => setIdx(i)}
                    className={`min-h-[36px] min-w-[38px] shrink-0 cursor-pointer rounded px-1.5 py-1 transition-colors [@media(pointer:coarse)]:min-h-[44px] ${
                      i === idx ? "font-semibold text-ink" : "hover:text-ink"
                    }`}
                  >
                    {r.threshold.toFixed(2)}
                  </button>
                ))}
              </div>
            </div>

            {/* Chart directly on panel surface */}
            <div className="mt-6 border-t border-line pt-4">
              <div className="mb-3 flex flex-wrap items-center gap-4 text-[12px] text-ink-3">
                <span className="inline-flex items-center gap-1.5 text-ink-2">
                  <span className="h-[2px] w-3 rounded-full bg-[var(--chart-curve-1)]" aria-hidden="true" />
                  Hit rate ({point.hitRate.toFixed(1)}%)
                </span>
                <span className="inline-flex items-center gap-1.5 text-ink-2">
                  <span className="h-[2px] w-3 rounded-full bg-[var(--chart-curve-2)]" aria-hidden="true" />
                  Wrong among hits ({point.wrongAmongHits.toFixed(1)}%)
                </span>
                <span className="ml-auto font-mono text-[11.5px] tabular-nums text-ink-3">
                  Duplicates caught: {point.duplicatesCaught.toFixed(1)}%
                </span>
              </div>

              <svg
                viewBox={`0 0 ${W} ${H}`}
                className="h-auto w-full overflow-visible"
                role="img"
                aria-label="Hit rate versus wrong answer rate across cosine thresholds"
              >
                <defs>
                  <linearGradient id="qqp-wrong-grad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--chart-fill-2-top)" />
                    <stop offset="100%" stopColor="var(--chart-fill-2-bot)" />
                  </linearGradient>
                </defs>
                {[0, 25, 50, 75, 100].map((v) => (
                  <g key={v}>
                    <line x1={PAD_L} y1={yAt(v)} x2={W - PAD_R} y2={yAt(v)} stroke="var(--chart-grid)" strokeWidth={1} />
                    <text
                      x={PAD_L - 8}
                      y={yAt(v) + 3.5}
                      textAnchor="end"
                      fill="var(--chart-axis)"
                      fontSize={10}
                      fontFamily="var(--font-mono)"
                    >
                      {v}%
                    </text>
                  </g>
                ))}
                <path d={wrongArea} fill="url(#qqp-wrong-grad)" />
                <line
                  x1={xAt(idx)}
                  y1={PAD_T}
                  x2={xAt(idx)}
                  y2={PAD_T + plotH}
                  stroke="var(--border-active)"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                />
                <path
                  d={hitPath}
                  fill="none"
                  stroke="var(--chart-curve-1)"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d={wrongPath}
                  fill="none"
                  stroke="var(--chart-curve-2)"
                  strokeWidth={1.75}
                  strokeDasharray="4 3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx={xAt(idx)} cy={yAt(point.hitRate)} r={4} fill="var(--surface)" stroke="var(--ink)" strokeWidth={1.8} />
                <circle cx={xAt(idx)} cy={yAt(point.wrongAmongHits)} r={4} fill="var(--surface)" stroke="var(--ink-2)" strokeWidth={1.8} />
                {[0, 2, 4, 6, 8].map((i) => (
                  <text
                    key={i}
                    x={xAt(i)}
                    y={H - 6}
                    textAnchor="middle"
                    fill="var(--chart-axis)"
                    fontSize={10}
                    fontFamily="var(--font-mono)"
                  >
                    {sweep.rows[i].threshold.toFixed(2)}
                  </text>
                ))}
              </svg>
            </div>
          </div>

          <div className="flex min-w-0 flex-col justify-between bg-code-bg p-5 sm:p-7">
            <div>
              <h3 className="text-[19px] font-semibold leading-snug tracking-[-0.025em] text-ink">
                Even at 0.99 cosine, wrong hits stay above 6%.
              </h3>
              <p className="mt-2 text-[13.5px] leading-relaxed text-ink-2">
                Raising a single global cutoff collapses hit rate to 1.5%-2.4% while still leaking wrong answers.
                Per-entry thresholds plus a verifier gate break that tradeoff.
              </p>

              <div className="mt-6 divide-y divide-line border-t border-b border-line">
                {COMPARE_ROWS.map((row) => {
                  const pctWidth = Math.max(3, Math.min(100, (row.wrongPct / 33) * 100));
                  return (
                    <div key={row.label} className="py-3.5">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-[13.5px] font-medium text-ink">{row.label}</span>
                        <span className={`shrink-0 font-mono text-[13.5px] font-semibold tabular-nums ${row.best ? "text-ink" : "text-ink-2"}`}>
                          {row.wrongPct}%
                        </span>
                      </div>
                      <div className="mt-2 h-[3px] w-full overflow-hidden rounded-full bg-surface-active">
                        <div
                          className={`h-full w-full origin-left rounded-full transition-transform duration-300 ${row.best ? "bg-ink" : "bg-ink-2"}`}
                          style={{ transform: `scaleX(${pctWidth / 100})` }}
                        />
                      </div>
                      <div className="mt-1.5 font-mono text-[11px] text-ink-3">{row.sub}</div>
                    </div>
                  );
                })}
              </div>
            </div>

            <p className="mt-6 text-[12px] leading-relaxed text-ink-3">
              Sources: 40,430 Quora QQP pairs and 63,796 LM Arena prompts (E5-large).
            </p>
          </div>
        </div>
      )}

      {/* TAB 2: Evil-twin traps */}
      {tab === "traps" && (
        <div
          id="bench-view-panel-traps"
          role="tabpanel"
          aria-labelledby="bench-view-tab-traps"
          className="soft-swap overflow-x-auto p-5 sm:p-6"
        >
          <table className="w-full min-w-[660px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-line-strong text-[11.5px] font-medium text-ink-3">
                <th className="py-2.5 pr-4">Perturbation (2,902 pairs)</th>
                <th className="px-3 py-2.5">Example</th>
                <th className="px-3 py-2.5 text-right">MiniLM @ 0.80</th>
                <th className="px-3 py-2.5 text-right">MiniLM @ 0.99</th>
                <th className="px-3 py-2.5 text-right">NLI Verifier</th>
                <th className="pl-3 py-2.5 text-right">Quora 82M</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {TRAP_ROWS.map((row) => (
                <tr key={row.type} className={row.positive ? "bg-code-bg" : "hover:bg-surface-hover"}>
                  <td className="py-3 pr-4 font-medium text-ink">{row.type}</td>
                  <td className="px-3 py-3 font-mono text-[12px] text-ink-2">{row.example}</td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-ink">
                    {row.minilm080}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-ink-2">
                    {row.minilm099}
                  </td>
                  <td className="px-3 py-3 text-right font-mono font-medium tabular-nums text-ink">
                    {row.nli}
                  </td>
                  <td className="pl-3 py-3 text-right font-mono tabular-nums text-ink-2">
                    {row.quora}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-4 text-[12.5px] leading-relaxed text-ink-3">
            Lower % is better on the first six rows (false-hit leakage); higher % is better on &ldquo;Harmless
            reword&rdquo;. Role swaps remain hard for off-the-shelf verifiers, motivating domain-specific tuning on
            shadow logs.
          </p>
        </div>
      )}

      {/* TAB 3: Local Speed */}
      {tab === "latency" && (
        <div
          id="bench-view-panel-latency"
          role="tabpanel"
          aria-labelledby="bench-view-tab-latency"
          className="soft-swap overflow-x-auto p-5 sm:p-6"
        >
          <table className="w-full min-w-[660px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-line-strong text-[11.5px] font-medium text-ink-3">
                <th className="py-2.5 pr-4">Stage</th>
                <th className="px-3 py-2.5">Backend</th>
                <th className="px-3 py-2.5 text-right">p50</th>
                <th className="px-3 py-2.5 text-right">p95</th>
                <th className="pl-3 py-2.5">Findings (Apple M3 Pro)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {LATENCY_ROWS.map((row) => {
                const rejected = row.component.includes("rejected");
                return (
                  <tr key={row.option} className={rejected ? "bg-code-bg/60" : "hover:bg-surface-hover"}>
                    <td className={`py-3 pr-4 font-medium ${rejected ? "text-ink-2 line-through decoration-ink-3" : "text-ink"}`}>
                      {row.component}
                    </td>
                    <td className="px-3 py-3 font-mono text-[12px] text-ink-2">{row.option}</td>
                    <td className={`px-3 py-3 text-right font-mono font-medium tabular-nums ${rejected ? "text-ink-3" : "text-ink"}`}>
                      {row.p50}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-[12px] tabular-nums text-ink-2">{row.p95}</td>
                    <td className="pl-3 py-3 text-[12px] text-ink-2">{row.detail}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-4 text-[12.5px] text-ink-3">
            Measured on macOS arm64 (Apple M3 Pro, 12 cores, 18 GB).
          </p>
        </div>
      )}
    </div>
  );
}

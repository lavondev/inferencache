"use client";

import { CheckCircle, ShieldWarning } from "@phosphor-icons/react";
import Link from "next/link";
import { useState } from "react";
import { SegmentedControl, type SegOption } from "./ui/InferencacheUI";

type HeroTab = "local" | "proxy";
type AgentId = "all" | "claude" | "antigravity" | "codex";

const HERO_TABS: readonly SegOption<HeroTab>[] = [
  { id: "local", label: "Your usage" },
  { id: "proxy", label: "Optional: for app builders" },
];

interface SeriesPoint {
  d: string;
  cached: number;
  fresh: number;
  brk: number;
  brkUsd: number;
}

interface AgentSnapshot {
  apiEquiv: number;
  sessions: number;
  cacheHit: number;
  freshSpendPct: number;
  breaksUsd: number;
  breaksCount: number;
  wait: string;
  waitSub: string;
  lead: string;
  series: readonly SeriesPoint[];
}

const AGENT_DATA: Record<AgentId, AgentSnapshot> = {
  all: {
    apiEquiv: 878.13,
    sessions: 161,
    cacheHit: 96.4,
    freshSpendPct: 23.4,
    breaksUsd: 123.33,
    breaksCount: 106,
    wait: "19h 57m",
    waitSub: "9h 33m thinking, 10h 24m using tools",
    lead: "96.4% of what your agents read came from the cheap saved copy. But that copy was lost 106 times, adding $123.33.",
    series: [
      { d: "Nov 13", cached: 22, fresh: 7, brk: 0, brkUsd: 0 },
      { d: "Nov 15", cached: 31, fresh: 9, brk: 0, brkUsd: 0 },
      { d: "Nov 17", cached: 26, fresh: 11, brk: 3, brkUsd: 4.1 },
      { d: "Nov 19", cached: 44, fresh: 14, brk: 0, brkUsd: 0 },
      { d: "Nov 21", cached: 48, fresh: 16, brk: 7, brkUsd: 14.2 },
      { d: "Nov 23", cached: 30, fresh: 9, brk: 0, brkUsd: 0 },
      { d: "Nov 25", cached: 38, fresh: 12, brk: 0, brkUsd: 0 },
      { d: "Nov 27", cached: 64, fresh: 21, brk: 9, brkUsd: 18.4 },
      { d: "Nov 29", cached: 52, fresh: 15, brk: 0, brkUsd: 0 },
      { d: "Dec 01", cached: 34, fresh: 10, brk: 2, brkUsd: 3.8 },
      { d: "Dec 03", cached: 41, fresh: 11, brk: 0, brkUsd: 0 },
      { d: "Dec 05", cached: 46, fresh: 13, brk: 0, brkUsd: 0 },
      { d: "Dec 08", cached: 29, fresh: 8, brk: 0, brkUsd: 0 },
      { d: "Dec 12", cached: 39, fresh: 10, brk: 1, brkUsd: 2.1 },
    ],
  },
  claude: {
    apiEquiv: 732.47,
    sessions: 104,
    cacheHit: 98.0,
    freshSpendPct: 21.0,
    breaksUsd: 97.48,
    breaksCount: 64,
    wait: "15h 32m",
    waitSub: "7h 55m thinking, 7h 37m using tools",
    lead: "Claude Code lost its saved copy 64 times, adding $97.48. All but one came after a pause of 5 minutes or more.",
    series: [
      { d: "Nov 13", cached: 19, fresh: 5, brk: 0, brkUsd: 0 },
      { d: "Nov 15", cached: 27, fresh: 7, brk: 0, brkUsd: 0 },
      { d: "Nov 17", cached: 22, fresh: 8, brk: 2, brkUsd: 3.1 },
      { d: "Nov 19", cached: 38, fresh: 10, brk: 0, brkUsd: 0 },
      { d: "Nov 21", cached: 42, fresh: 12, brk: 5, brkUsd: 11.4 },
      { d: "Nov 23", cached: 25, fresh: 7, brk: 0, brkUsd: 0 },
      { d: "Nov 25", cached: 33, fresh: 9, brk: 0, brkUsd: 0 },
      { d: "Nov 27", cached: 56, fresh: 16, brk: 7, brkUsd: 15.1 },
      { d: "Nov 29", cached: 45, fresh: 11, brk: 0, brkUsd: 0 },
      { d: "Dec 01", cached: 29, fresh: 8, brk: 2, brkUsd: 3.2 },
      { d: "Dec 03", cached: 35, fresh: 9, brk: 0, brkUsd: 0 },
      { d: "Dec 05", cached: 40, fresh: 10, brk: 0, brkUsd: 0 },
      { d: "Dec 08", cached: 24, fresh: 6, brk: 0, brkUsd: 0 },
      { d: "Dec 12", cached: 33, fresh: 8, brk: 1, brkUsd: 1.8 },
    ],
  },
  antigravity: {
    apiEquiv: 145.66,
    sessions: 57,
    cacheHit: 91.0,
    freshSpendPct: 34.2,
    breaksUsd: 25.85,
    breaksCount: 42,
    wait: "4h 25m",
    waitSub: "1h 38m thinking, 2h 47m using tools",
    lead: "Antigravity lost its saved copy 42 times, adding $25.85. And 21 of its 31 helper agents ran on top-priced models.",
    series: [
      { d: "Nov 13", cached: 3, fresh: 2, brk: 0, brkUsd: 0 },
      { d: "Nov 15", cached: 4, fresh: 2, brk: 0, brkUsd: 0 },
      { d: "Nov 17", cached: 4, fresh: 3, brk: 1, brkUsd: 1.0 },
      { d: "Nov 19", cached: 6, fresh: 4, brk: 0, brkUsd: 0 },
      { d: "Nov 21", cached: 6, fresh: 4, brk: 2, brkUsd: 2.8 },
      { d: "Nov 23", cached: 5, fresh: 2, brk: 0, brkUsd: 0 },
      { d: "Nov 25", cached: 5, fresh: 3, brk: 0, brkUsd: 0 },
      { d: "Nov 27", cached: 8, fresh: 5, brk: 2, brkUsd: 3.3 },
      { d: "Nov 29", cached: 7, fresh: 4, brk: 0, brkUsd: 0 },
      { d: "Dec 01", cached: 5, fresh: 2, brk: 0, brkUsd: 0 },
      { d: "Dec 03", cached: 6, fresh: 2, brk: 0, brkUsd: 0 },
      { d: "Dec 05", cached: 6, fresh: 3, brk: 0, brkUsd: 0 },
      { d: "Dec 08", cached: 5, fresh: 2, brk: 0, brkUsd: 0 },
      { d: "Dec 12", cached: 6, fresh: 2, brk: 0, brkUsd: 0 },
    ],
  },
  codex: {
    apiEquiv: 6.05,
    sessions: 12,
    cacheHit: 85.0,
    freshSpendPct: 21.4,
    breaksUsd: 0.0,
    breaksCount: 0,
    wait: "38m",
    waitSub: "24m thinking, 14m using tools",
    lead: "Codex read 85% from the cheap saved copy and never lost it across 12 sessions.",
    series: [
      { d: "Nov 13", cached: 0.4, fresh: 0.1, brk: 0, brkUsd: 0 },
      { d: "Nov 15", cached: 0.6, fresh: 0.2, brk: 0, brkUsd: 0 },
      { d: "Nov 17", cached: 0.2, fresh: 0.1, brk: 0, brkUsd: 0 },
      { d: "Nov 19", cached: 0.9, fresh: 0.2, brk: 0, brkUsd: 0 },
      { d: "Nov 21", cached: 0.7, fresh: 0.2, brk: 0, brkUsd: 0 },
      { d: "Nov 23", cached: 0.3, fresh: 0.1, brk: 0, brkUsd: 0 },
      { d: "Nov 25", cached: 0.8, fresh: 0.2, brk: 0, brkUsd: 0 },
      { d: "Nov 27", cached: 1.1, fresh: 0.3, brk: 0, brkUsd: 0 },
      { d: "Nov 29", cached: 0.5, fresh: 0.1, brk: 0, brkUsd: 0 },
      { d: "Dec 01", cached: 0.4, fresh: 0.1, brk: 0, brkUsd: 0 },
      { d: "Dec 03", cached: 0.6, fresh: 0.2, brk: 0, brkUsd: 0 },
      { d: "Dec 05", cached: 0.5, fresh: 0.1, brk: 0, brkUsd: 0 },
      { d: "Dec 08", cached: 0.3, fresh: 0.1, brk: 0, brkUsd: 0 },
      { d: "Dec 12", cached: 0.4, fresh: 0.1, brk: 0, brkUsd: 0 },
    ],
  },
};

const AGENT_LIST: readonly { id: Exclude<AgentId, "all">; name: string; sub: string; val: string; extra: string }[] = [
  { id: "claude", name: "Claude Code", sub: "104 sessions · 67% of tools unused", val: "$732.47", extra: "$97.48 extra" },
  { id: "antigravity", name: "Antigravity", sub: "57 sessions · 91% reused", val: "$145.66", extra: "$25.85 extra" },
  { id: "codex", name: "Codex", sub: "12 sessions · 85% reused", val: "$6.05", extra: "$0 extra" },
];

const SAMPLE_LOG = [
  {
    question: "Update my billing card",
    note: "The exact same request, seen before",
    observed: "Exact repeat",
    upstream: "Sent as usual · $0.012",
    guarded: false,
  },
  {
    question: "How do I cancel my plan?",
    note: "Same words, with only small formatting differences",
    observed: "Same words",
    upstream: "Sent as usual · $0.012",
    guarded: false,
  },
  {
    question: "Can't I cancel my plan?",
    note: "Looks similar but means something different, so it isn't a repeat",
    observed: "Different",
    upstream: "Sent as usual · $0.012",
    guarded: true,
  },
  {
    question: "lookup_ticket({ id: 4821 })",
    note: "Needs a live lookup, so it isn't counted as a saving",
    observed: "Not counted",
    upstream: "Sent as usual · $0.012",
    guarded: true,
  },
] as const;

function smoothPath(pts: readonly { x: number; y: number }[]): string {
  if (pts.length < 2) return "";
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

const fmtUsd = (n: number) => (n < 10 ? `$${n.toFixed(2)}` : `$${Math.round(n).toLocaleString()}`);

export function HeroIllustration() {
  const [tab, setTab] = useState<HeroTab>("local");
  const [agent, setAgent] = useState<AgentId>("all");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const d = AGENT_DATA[agent];
  const W = 640;
  const H = 224;
  const padL = 40;
  const padR = 14;
  const padT = 14;
  const padB = 28;
  const pw = W - padL - padR;
  const ph = H - padT - padB;
  const maxY = Math.max(...d.series.map((p) => p.cached + p.fresh), 1) * 1.15;
  const xAt = (i: number) => padL + (i / (d.series.length - 1)) * pw;
  const yAt = (v: number) => padT + ph - (v / maxY) * ph;

  const totalPts = d.series.map((p, i) => ({ x: xAt(i), y: yAt(p.cached + p.fresh) }));
  const cachedPts = d.series.map((p, i) => ({ x: xAt(i), y: yAt(p.cached) }));
  const curveTotal = smoothPath(totalPts);
  const areaTotal = `${curveTotal} L ${xAt(d.series.length - 1).toFixed(1)} ${(padT + ph).toFixed(1)} L ${xAt(0).toFixed(1)} ${(padT + ph).toFixed(1)} Z`;
  const curveCached = smoothPath(cachedPts);
  const areaCached = `${curveCached} L ${xAt(d.series.length - 1).toFixed(1)} ${(padT + ph).toFixed(1)} L ${xAt(0).toFixed(1)} ${(padT + ph).toFixed(1)} Z`;
  const ticks = [0, 0.33, 0.66, 1].map((f) => ({
    y: padT + ph * (1 - f),
    label: maxY < 5 ? `$${(maxY * f).toFixed(1)}` : `$${Math.round(maxY * f)}`,
  }));
  const hovered = hoverIdx !== null ? d.series[hoverIdx] : null;

  return (
    <div className="min-w-0">
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          options={HERO_TABS}
          value={tab}
          onChange={setTab}
          ariaLabel="Switch local diagnostics preview"
          size="sm"
          idPrefix="hero-track"
        />
        <span className="font-mono text-[11.5px] text-ink-3">
          {tab === "local" ? "Only reads your logs" : "Runs on your computer"}
        </span>
      </div>

      {tab === "local" ? (
        <div
          key="local"
          id="hero-track-panel-local"
          role="tabpanel"
          aria-labelledby="hero-track-tab-local"
          className="soft-swap ic-panel overflow-hidden"
        >
          {/* Top 4-column telemetry metrics */}
          <div className="grid grid-cols-2 border-b border-line lg:grid-cols-4">
            <div className="border-b border-line px-4 py-3.5 sm:px-5 sm:py-4 lg:border-b-0">
              <div className="text-[11.5px] text-ink-3">Value of work done</div>
              <div className="mt-1 text-[21px] font-semibold tracking-[-0.03em] tabular-nums text-ink sm:text-[26px]">
                ${d.apiEquiv.toFixed(2)}
              </div>
              <div className="mt-1 text-[11.5px] text-ink-3 tabular-nums">{d.sessions} sessions, at API prices</div>
            </div>

            <div className="border-b border-l border-line px-4 py-3.5 sm:px-5 sm:py-4 lg:border-b-0">
              <div className="text-[11.5px] text-ink-3">Read from saved copy</div>
              <div className="mt-1 text-[21px] font-semibold tracking-[-0.03em] tabular-nums text-ink sm:text-[26px]">
                {d.cacheHit.toFixed(1)}%
              </div>
              <div className="mt-1 text-[11.5px] text-ink-3 tabular-nums">
                {d.freshSpendPct.toFixed(1)}% of cost was new work
              </div>
            </div>

            <div className="px-4 py-3.5 sm:px-5 sm:py-4 lg:border-l lg:border-line">
              <div className="text-[11.5px] text-ink-3">Extra cost of lost copies</div>
              <div className="mt-1 text-[21px] font-semibold tracking-[-0.03em] tabular-nums text-ink sm:text-[26px]">
                {d.breaksUsd > 0 ? `+$${d.breaksUsd.toFixed(2)}` : "$0.00"}
              </div>
              <div className="mt-1 text-[11.5px] text-ink-3 tabular-nums">Saved copy lost {d.breaksCount} times</div>
            </div>

            <div className="border-l border-line px-4 py-3.5 sm:px-5 sm:py-4">
              <div className="text-[11.5px] text-ink-3">Time spent waiting</div>
              <div className="mt-1 text-[21px] font-semibold tracking-[-0.03em] tabular-nums text-ink sm:text-[26px]">
                {d.wait}
              </div>
              <div className="mt-1 text-[11.5px] text-ink-3">{d.waitSub}</div>
            </div>
          </div>

          <div className="grid lg:grid-cols-[0.36fr_0.64fr]">
            <div className="flex flex-col justify-between gap-4 border-b border-line p-4 sm:gap-5 sm:p-6 lg:border-r lg:border-b-0">
              <div>
                <div className="text-[12px] font-medium text-ink-3">What happened over 30 days</div>
                <p className="mt-2 text-[14.5px] font-medium leading-[1.45] tracking-[-0.015em] text-ink sm:text-[15px]">
                  {d.lead}
                </p>
              </div>

              <div className="flex flex-col gap-1 border-t border-line pt-3.5">
                {AGENT_LIST.map((item) => {
                  const pressed = agent === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={pressed}
                      onClick={() => {
                        setAgent(pressed ? "all" : item.id);
                        setHoverIdx(null);
                      }}
                      className={`-mx-2 flex min-h-[48px] cursor-pointer items-center justify-between gap-3 rounded-[8px] border px-2.5 py-2 text-left transition-colors duration-150 ${
                        pressed
                          ? "border-line-strong bg-surface-2"
                          : "border-transparent hover:bg-surface-hover"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-ink">{item.name}</div>
                        <div className="text-[11.5px] text-ink-3">{item.sub}</div>
                      </div>
                      <div className="shrink-0 text-right font-mono text-[12.5px] tabular-nums text-ink">
                        <div>{item.val}</div>
                        <div className="text-[11px] text-ink-3">{item.extra}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex min-w-0 flex-col justify-between p-4 sm:p-6">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-ink-3">Daily usage, at API prices</span>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-ink-3 sm:gap-4 sm:text-[11.5px]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-[3px] w-2.5 rounded-full bg-[var(--chart-curve-1)]" aria-hidden="true" />
                    Reused (cheap)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-[3px] w-2.5 rounded-full bg-[var(--chart-curve-2)]" aria-hidden="true" />
                    New work
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
                    Saved copy lost
                  </span>
                </div>
              </div>

              {/* Compact inline readout bar on mobile when a point is tapped */}
              <div className="mb-2 flex min-h-[24px] items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-ink-3 sm:hidden">
                {hovered ? (
                  <>
                    <span className="text-ink">
                      {hovered.d}: {fmtUsd(hovered.cached + hovered.fresh)} (
                      {Math.round((hovered.fresh / Math.max(0.01, hovered.cached + hovered.fresh)) * 100)}% new)
                    </span>
                    <span className={hovered.brk > 0 ? "text-sig-alert" : "text-ink-3"}>
                      {hovered.brk > 0 ? `Copy lost ${hovered.brk}x (+$${hovered.brkUsd.toFixed(2)})` : "No copies lost"}
                    </span>
                  </>
                ) : (
                  <span>Tap the chart to see each day</span>
                )}
              </div>

              <div className="relative flex-1 min-h-[168px] sm:min-h-[205px]">
                <svg
                  viewBox={`0 0 ${W} ${H}`}
                  className="h-auto w-full overflow-visible"
                  role="img"
                  aria-label="Daily reused and new work, valued at API prices"
                  onMouseLeave={() => setHoverIdx(null)}
                >
                  <defs>
                    <linearGradient id="hero-g-total" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-fill-2-top)" stopOpacity="1" />
                      <stop offset="60%" stopColor="var(--chart-fill-2-top)" stopOpacity="0.24" />
                      <stop offset="100%" stopColor="var(--chart-fill-2-bot)" stopOpacity="0" />
                    </linearGradient>
                    <linearGradient id="hero-g-cached" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-fill-1-top)" stopOpacity="1" />
                      <stop offset="60%" stopColor="var(--chart-fill-1-top)" stopOpacity="0.28" />
                      <stop offset="100%" stopColor="var(--chart-fill-1-bot)" stopOpacity="0" />
                    </linearGradient>
                  </defs>

                  {ticks.map((t) => (
                    <g key={t.label}>
                      <line
                        x1={padL}
                        y1={t.y}
                        x2={W - padR}
                        y2={t.y}
                        stroke="var(--chart-grid)"
                        strokeWidth={1}
                      />
                      <text
                        x={padL - 8}
                        y={t.y + 4}
                        textAnchor="end"
                        fill="var(--chart-axis)"
                        fontSize={12}
                        fontFamily="var(--font-mono)"
                      >
                        {t.label}
                      </text>
                    </g>
                  ))}

                  <path d={areaTotal} fill="url(#hero-g-total)" />
                  <path d={curveTotal} fill="none" stroke="var(--chart-curve-2)" strokeWidth={1.4} />

                  <path d={areaCached} fill="url(#hero-g-cached)" />
                  <path d={curveCached} fill="none" stroke="var(--chart-curve-1)" strokeWidth={1.8} />

                  {hoverIdx !== null && (
                    <line
                      x1={xAt(hoverIdx)}
                      y1={padT}
                      x2={xAt(hoverIdx)}
                      y2={padT + ph}
                      stroke="var(--border-active)"
                      strokeWidth={1}
                      strokeDasharray="2 3"
                    />
                  )}

                  {d.series.map((p, i) =>
                    p.brk > 0 ? (
                      <circle
                        key={p.d}
                        cx={xAt(i)}
                        cy={totalPts[i].y}
                        r={4.5}
                        fill="var(--accent)"
                        stroke="var(--surface)"
                        strokeWidth={1.6}
                      />
                    ) : null,
                  )}

                  {[0, 3, 6, 9, 13].map((idx) => (
                    <text
                      key={d.series[idx].d}
                      x={xAt(idx)}
                      y={H - 5}
                      textAnchor="middle"
                      fill="var(--chart-axis)"
                      fontSize={12}
                      fontFamily="var(--font-mono)"
                    >
                      {d.series[idx].d}
                    </text>
                  ))}

                  {d.series.map((p, i) => {
                    const bw = pw / (d.series.length - 1);
                    const rx = Math.max(padL, xAt(i) - bw / 2);
                    const totalUsd = fmtUsd(p.cached + p.fresh);
                    const freshPct = Math.round((p.fresh / Math.max(0.01, p.cached + p.fresh)) * 100);
                    const breakSummary = p.brk > 0 ? `saved copy lost ${p.brk} times (+$${p.brkUsd.toFixed(2)})` : "saved copy never lost";
                    return (
                      <rect
                        key={p.d}
                        x={rx}
                        y={padT}
                        width={bw}
                        height={ph}
                        fill="transparent"
                        tabIndex={0}
                        role="button"
                        aria-label={`${p.d}: ${totalUsd} total, ${freshPct}% new work, ${breakSummary}`}
                        className="cursor-crosshair focus-visible:outline-none"
                        onMouseEnter={() => setHoverIdx(i)}
                        onClick={() => setHoverIdx((cur) => (cur === i ? null : i))}
                        onFocus={() => setHoverIdx(i)}
                        onBlur={() => setHoverIdx((cur) => (cur === i ? null : cur))}
                      />
                    );
                  })}
                </svg>

                {hovered && hoverIdx !== null && (
                  <div className="pointer-events-none absolute top-2 right-2 hidden rounded-[9px] border border-tooltip-border bg-tooltip-bg px-3 py-2 text-[11.5px] text-tooltip-ink shadow-lg tabular-nums sm:block">
                    <div className="flex items-center justify-between gap-4 border-b border-tooltip-border pb-1 font-medium">
                      <span>{hovered.d}</span>
                      <span className="font-mono">{fmtUsd(hovered.cached + hovered.fresh)}</span>
                    </div>
                    <div className="mt-1 flex justify-between gap-4 text-tooltip-muted">
                      <span>New / reused</span>
                      <span className="font-mono text-tooltip-ink">
                        {Math.round((hovered.fresh / Math.max(0.01, hovered.cached + hovered.fresh)) * 100)}% /{" "}
                        {Math.round((hovered.cached / Math.max(0.01, hovered.cached + hovered.fresh)) * 100)}%
                      </span>
                    </div>
                    <div className="flex justify-between gap-4 text-tooltip-muted">
                      <span>Saved copy lost</span>
                      <span
                        className={`inline-flex items-center gap-1 font-mono ${
                          hovered.brk > 0 ? "text-tooltip-alert" : "text-tooltip-ink"
                        }`}
                      >
                        {hovered.brk > 0 && <ShieldWarning className="h-3 w-3 shrink-0" weight="bold" aria-hidden="true" />}
                        <span>
                          {hovered.brk > 0 ? `${hovered.brk}x (+$${hovered.brkUsd.toFixed(2)})` : "Never"}
                        </span>
                      </span>
                    </div>
                  </div>
                )}
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-[12px] text-ink-3">
                <span>Sample data from 30 days of use.</span>
                <Link
                  href="/docs/diagnostics"
                  className="font-medium text-ink underline-offset-4 transition-colors hover:text-accent hover:underline"
                >
                  What each check means
                </Link>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div
          key="proxy"
          id="hero-track-panel-proxy"
          role="tabpanel"
          aria-labelledby="hero-track-tab-proxy"
          className="soft-swap ic-panel overflow-hidden"
        >
          <div className="grid lg:grid-cols-[0.38fr_0.62fr]">
            <div className="flex flex-col justify-between gap-5 border-b border-line p-4 sm:p-6 lg:border-r lg:border-b-0">
              <div>
                <div className="text-[12px] text-ink-3">Optional request recorder</div>
                <div className="mt-2 text-[22px] font-semibold tracking-[-0.03em] tabular-nums text-ink sm:text-[26px]">
                  Nothing altered
                </div>
                <p className="mt-2 text-[13px] leading-[1.55] text-ink-2">
                  Building your own app with Claude or OpenAI? This passes every request straight through, unchanged, and
                  counts how often your app pays for the same question twice.
                </p>
              </div>

              <div className="space-y-2 border-t border-line pt-4 font-mono text-[11.5px] tabular-nums text-ink-3">
                <div className="flex items-center justify-between gap-2">
                  <span>Don&rsquo;t save any text</span>
                  <span className="text-ink">--hashes-only</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>Only use coding agents?</span>
                  <span className="text-ink">You don&rsquo;t need this</span>
                </div>
              </div>
            </div>

            <div className="min-w-0">
              <div className="hidden grid-cols-[minmax(0,1fr)_auto_auto] gap-x-4 border-b border-line px-5 py-3 text-[11.5px] font-medium text-ink-3 sm:grid">
                <span>Request from your app</span>
                <span className="text-right">Repeat?</span>
                <span className="text-right">What happened</span>
              </div>

              <div className="divide-y divide-line">
                {SAMPLE_LOG.map((row) => (
                  <div
                    key={row.question}
                    className={`flex flex-col gap-2 px-4 py-3.5 sm:grid sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:gap-x-4 sm:px-5 ${
                      row.guarded ? "bg-code-bg" : ""
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-medium text-ink sm:truncate">{row.question}</div>
                      <div className="mt-0.5 text-[11.5px] text-ink-3">{row.note}</div>
                    </div>

                    <div className="flex items-center justify-between gap-3 sm:contents">
                      <span
                        className={`inline-flex items-center gap-1.5 whitespace-nowrap font-mono text-[11.5px] ${
                          row.guarded ? "text-ink-2" : "text-sig-ok"
                        }`}
                      >
                        {row.guarded ? (
                          <ShieldWarning className="h-3.5 w-3.5 shrink-0" weight="bold" aria-hidden="true" />
                        ) : (
                          <CheckCircle className="h-3.5 w-3.5 shrink-0" weight="bold" aria-hidden="true" />
                        )}
                        <span>{row.observed}</span>
                      </span>

                      <span className="font-mono text-[12px] tabular-nums text-ink-2">{row.upstream}</span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-code-bg px-4 py-3 text-[12px] text-ink-3 sm:px-5">
                <span>It only counts. Your app gets the same answers as before.</span>
                <div className="flex items-center gap-4">
                  <Link
                    href="/docs/shadow-mode"
                    className="font-medium text-ink underline-offset-4 transition-colors hover:text-accent hover:underline"
                  >
                    How it works
                  </Link>
                  <Link
                    href="/benchmarks"
                    className="font-medium text-ink underline-offset-4 transition-colors hover:text-accent hover:underline"
                  >
                    See the tests
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

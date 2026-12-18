import { type MouseEvent, useState } from "react";
import { cn } from "@/lib/utils";
import { shortDay } from "./model";
import { useMeasure } from "./unit";

export interface Ridge {
  key: string;
  curve: readonly number[];
}

/** The curve as Bezier handles: samples are evenly spaced, so x runs straight and only y bends. */
function handles(curve: readonly number[]) {
  const at = (i: number) => curve[Math.max(0, Math.min(curve.length - 1, i))];
  return curve.slice(0, -1).map((v, i) => {
    const next = at(i + 1);
    const lo = Math.min(v, next);
    const hi = Math.max(v, next);
    // Held between the two samples, so a drop never swings below zero.
    const hold = (n: number) => Math.max(lo, Math.min(hi, n));
    return [v, hold(v + (next - at(i - 1)) / 6), hold(next - (at(i + 2) - v) / 6), next] as const;
  });
}

const bezier = ([a, b, c, d]: readonly [number, number, number, number], t: number) => {
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
};

/** A curve's value a share of the way along it, 0 to 1, on the same smooth line the chart draws. */
export function readCurve(curve: readonly number[], share: number) {
  if (curve.length < 2) return curve[0] ?? 0;
  const x = Math.min(curve.length - 1.0001, Math.max(0, share) * (curve.length - 1));
  return bezier(handles(curve)[Math.floor(x)], x % 1);
}

/** The smooth line through a curve, as `count` evenly spaced values. */
export function sampleCurve(curve: readonly number[], count: number) {
  if (curve.length < 2) return Array.from({ length: count }, () => curve[0] ?? 0);
  const parts = handles(curve);
  return Array.from({ length: count }, (_, k) => {
    const x = Math.min(curve.length - 1.0001, (k / (count - 1)) * (curve.length - 1));
    return bezier(parts[Math.floor(x)], x % 1);
  });
}

const RIDGE_H = 320;

/**
 * Every session's context as a range of hills, one behind the other. Move along the picked one to read it, click
 * another to pick it. The list beside it does the same job for a keyboard.
 */
export function Ridgeline({
  ridges,
  selected,
  onSelect,
  onScrub,
  className,
}: {
  ridges: readonly Ridge[];
  selected: string;
  onSelect: (key: string) => void;
  /** How far along the picked session the pointer is, 0 to 1, and its context there. */
  onScrub: (at: { share: number; value: number } | null) => void;
  className?: string;
}) {
  const [share, setShare] = useState<number | null>(null);
  const peak = Math.max(1, ...ridges.flatMap((r) => r.curve));
  const swell = Math.min(150, 70 + 400 / ridges.length);
  const step = ridges.length > 1 ? (RIDGE_H - swell - 10) / (ridges.length - 1) : 0;
  const base = (i: number) => swell + 4 + i * step;
  const y = (i: number, v: number) => base(i) - (v / peak) * swell;
  const index = Math.max(0, ridges.findIndex((r) => r.key === selected));

  const trace = (i: number) => {
    const raw = ridges[i].curve;
    const curve = raw.length > 1 ? raw : [raw[0] ?? 0, raw[0] ?? 0];
    const dx = 1000 / (curve.length - 1);
    const line = handles(curve).map(
      ([, b, c, d], k) =>
        `C${(k * dx + dx / 3).toFixed(1)} ${y(i, b).toFixed(1)} ${((k + 1) * dx - dx / 3).toFixed(1)} ${y(i, c).toFixed(1)} ${((k + 1) * dx).toFixed(1)} ${y(i, d).toFixed(1)}`
    );
    return `M0 ${y(i, curve[0]).toFixed(1)}${line.join("")}`;
  };
  const read = (i: number, s: number) => {
    const curve = ridges[i]?.curve ?? [];
    if (curve.length < 2) return curve[0] ?? 0;
    const x = Math.min(curve.length - 1.0001, s * (curve.length - 1));
    return bezier(handles(curve)[Math.floor(x)], x % 1);
  };
  const place = (e: MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)), y: ((e.clientY - box.top) / box.height) * RIDGE_H };
  };

  return (
    <div
      aria-hidden="true"
      className={cn("relative cursor-crosshair touch-pan-y select-none", className)}
      onPointerMove={(e) => {
        const { x } = place(e);
        setShare(x);
        onScrub({ share: x, value: read(index, x) });
      }}
      onPointerLeave={() => {
        setShare(null);
        onScrub(null);
      }}
      onClick={(e) => {
        const p = place(e);
        // The nearest hill whose ground is at or below the pointer and whose line is above it, front ones first.
        let best = ridges.length - 1;
        for (let i = ridges.length - 1; i >= 0; i--) {
          if (p.y >= y(i, read(i, p.x)) - 4 && p.y <= base(i) + step) {
            best = i;
            break;
          }
        }
        if (ridges[best]) onSelect(ridges[best].key);
      }}
    >
      <svg viewBox={`0 0 1000 ${RIDGE_H}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
        {ridges.map((r, i) => (
          <g key={r.key} className="ic-ridge" style={{ animationDelay: `${i * 45}ms` }}>
            <path d={`${trace(i)}L1000 ${base(i) + 1}L0 ${base(i) + 1}Z`} className="fill-card" />
            <path d={trace(i)} fill="none" strokeLinejoin="round" vectorEffect="non-scaling-stroke" strokeWidth="1.2" className="stroke-ink/40" />
          </g>
        ))}
        {/* The picked one again, in front of everything, so no other hill hides a part of it. */}
        {ridges[index] && (
          <g key={ridges[index].key} className="ic-ridge">
            <path d={`${trace(index)}L1000 ${base(index)}L0 ${base(index)}Z`} className="fill-ink/14" />
            <path d={trace(index)} fill="none" strokeLinejoin="round" vectorEffect="non-scaling-stroke" strokeWidth="2.6" className="stroke-ink" />
          </g>
        )}
      </svg>
      {share !== null && ridges[index] && (
        <>
          <span
            className="pointer-events-none absolute w-px bg-ink/40"
            style={{
              left: `${share * 100}%`,
              top: `${(y(index, read(index, share)) / RIDGE_H) * 100}%`,
              bottom: `${(1 - base(index) / RIDGE_H) * 100}%`,
            }}
          />
          <span
            className="pointer-events-none absolute size-2.5 -translate-1/2 rounded-full bg-ink ring-[3px] ring-card"
            style={{ left: `${share * 100}%`, top: `${(y(index, read(index, share)) / RIDGE_H) * 100}%` }}
          />
        </>
      )}
    </div>
  );
}

const FIVE_HOURS = 5 * 3_600_000;

/** One bar per Claude Code 5-hour window, against the typical one. */
export function WindowBars({
  windows,
  within,
  asOf,
}: {
  windows: readonly { start: number; valueUsd: number; tokens: number }[];
  within: string;
  asOf: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const meas = useMeasure();
  if (windows.length === 0) return <p className="text-muted">No Claude Code windows in {within}.</p>;

  const of = (w: (typeof windows)[number]) => meas.pick(w.valueUsd, w.tokens);
  const sorted = windows.map(of).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const max = Math.max(sorted.at(-1) ?? 0, 1e-9);
  const active = hover === null ? null : windows[hover];

  return (
    <div>
      <p className="text-sm text-muted">Claude Code 5-hour windows</p>
      <p className="mt-3 text-4xl font-semibold tracking-[-0.035em] tabular-nums">{meas.text(active ? of(active) : median)}</p>
      <p className="mt-1.5 text-[13.5px] text-muted">
        {active
          ? `${shortDay(active.start)}${asOf < active.start + FIVE_HOURS ? ", open now" : ""}`
          : `Typical of ${windows.length} in ${within}. The largest reached ${meas.text(max)}.`}
      </p>
      <div
        role="img"
        aria-label={`${windows.length} windows, typically ${meas.text(median)}, at most ${meas.text(max)}`}
        className="relative mt-8 flex h-44 items-end gap-px border-b border-rule"
        onPointerLeave={() => setHover(null)}
      >
        {windows.map((w, i) => (
          <span key={w.start} onPointerEnter={() => setHover(i)} className="flex h-full min-w-0 flex-1 items-end justify-center">
            <span
              className={cn(
                "w-full max-w-3 rounded-t-[2px] transition-colors duration-150",
                hover === i ? "bg-ink" : hover === null ? "bg-ink/55" : "bg-ink/25"
              )}
              style={{ height: `${Math.max(1.5, (100 * of(w)) / max)}%` }}
            />
          </span>
        ))}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 border-t border-dashed border-ink/40"
          style={{ bottom: `${(100 * median) / max}%` }}
        />
      </div>
      <div className="mt-2 flex justify-between font-mono text-[11.5px] text-faint">
        <span>{shortDay(windows[0].start)}</span>
        <span>{shortDay(windows[windows.length - 1].start)}</span>
      </div>
    </div>
  );
}

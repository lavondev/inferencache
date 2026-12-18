"use client";

/**
 * @author: @dorianbaffier
 * @description: Spending Ring
 * @version: 1.0.0
 * @date: 2026-10-15
 * @license: MIT
 * @website: https://kokonutui.com
 * @github: https://github.com/kokonut-labs/kokonutui
 */

import {
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";

const SIZE = 240;
const C = SIZE / 2;
const R = 90;
const STROKE = 22;
// Degrees left empty between categories.
const GAP = 2.4;
// Spring for the ring's angle: rate in rad/s and damping ratio. A touch under
// critical so a flick settles onto its category with a small give.
const RATE = 11;
const DAMPING = 0.78;
// How far ahead a flick is projected when choosing where it lands, in seconds.
const PROJECT = 0.2;
// Movement under this many pixels is a tap, not a spin.
const TAP_SLOP = 5;

export interface SpendingCategory {
  name: string;
  amount: number;
  /** A line under the figure in the middle, in place of the share of the total. */
  note?: string;
  /** Tailwind classes for the segment stroke and the legend dot. */
  stroke: string;
  dot: string;
}

export interface SpendingRingProps {
  /** Names what the ring adds up. */
  label: string;
  categories: SpendingCategory[];
  format?: (amount: number) => string;
  /** The selected category. Changing it turns the ring. */
  value?: number;
  onSelect?: (index: number) => void;
  /** Hides the list under the ring, for a page that lays out its own. */
  legend?: boolean;
  ringClassName?: string;
  className?: string;
}

// The graduated dial around the ring. The marker takes the place of the top tick.
const TICKS = Array.from({ length: 71 }, (_, i) => (i + 1) * 5);

/** Wraps an angle into -180..180. */
const wrap = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;

/** A point on the ring, with 0° at the top and angles running clockwise. */
function polar(deg: number, r = R) {
  const rad = (deg * Math.PI) / 180;
  return [C + r * Math.sin(rad), C - r * Math.cos(rad)] as const;
}

function arc(start: number, end: number) {
  // A slice thinner than the gap still shows as a sliver.
  const mid = (start + end) / 2;
  const half = Math.max((end - start) / 2, 0.4);
  const from = mid - half;
  const to = mid + half;
  const [x0, y0] = polar(from);
  const [x1, y1] = polar(to);
  const large = to - from > 180 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${R} ${R} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/** The category whose slice covers an angle on the ring. */
function sliceAt(spans: { from: number; to: number }[], deg: number) {
  const a = ((deg % 360) + 360) % 360;
  const index = spans.findIndex((s) => a >= s.from && a < s.to);
  return index === -1 ? 0 : index;
}

/** One step of a damped spring, in small slices for stability. */
function springStep(
  state: { a: number; v: number },
  target: number,
  dt: number
) {
  const slices = Math.ceil(dt / (1 / 240));
  const h = dt / slices;
  for (let i = 0; i < slices; i++) {
    const accel =
      -RATE * RATE * (state.a - target) - 2 * DAMPING * RATE * state.v;
    state.v += accel * h;
    state.a += state.v * h;
  }
  return Math.abs(state.a - target) < 0.05 && Math.abs(state.v) < 2;
}

export default function SpendingRing({
  label,
  categories,
  format = (amount) => amount.toLocaleString("en-US"),
  value,
  onSelect,
  legend = true,
  ringClassName,
  className,
}: SpendingRingProps) {
  const [selected, setSelected] = useState(value ?? 0);
  const [dragging, setDragging] = useState(false);
  const ringRef = useRef<SVGGElement>(null);
  const selectedRef = useRef(value ?? 0);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  const total = categories.reduce((sum, c) => sum + c.amount, 0);
  const spans = useMemo(() => {
    const out: { from: number; to: number; mid: number }[] = [];
    for (const c of categories) {
      const from = out.at(-1)?.to ?? 0;
      const sweep = total ? (c.amount / total) * 360 : 360 / categories.length;
      out.push({ from, to: from + sweep, mid: from + sweep / 2 });
    }
    return out;
  }, [categories, total]);

  // The ring turns so the selected slice sits under the marker at the top.
  const sim = useRef({
    a: -(spans[value ?? 0]?.mid ?? 0),
    v: 0,
    target: -(spans[value ?? 0]?.mid ?? 0),
    raf: 0,
    last: 0,
    // While a flick coasts, the readout follows whatever passes the marker.
    coast: false,
    drag: null as null | {
      id: number;
      angle: number;
      time: number;
      moved: number;
      x: number;
      y: number;
    },
  });

  const paint = useCallback(() => {
    ringRef.current?.setAttribute(
      "transform",
      `rotate(${sim.current.a.toFixed(3)} ${C} ${C})`
    );
  }, []);

  /** Show whichever slice is under the marker right now. */
  const track = useCallback(() => {
    const index = sliceAt(spans, -sim.current.a);
    if (index !== selectedRef.current) {
      selectedRef.current = index;
      setSelected(index);
      onSelectRef.current?.(index);
    }
  }, [spans]);

  // The next frame always runs the newest tick, so figures that change halfway
  // through a movement are drawn at once.
  const loop = useRef<FrameRequestCallback>(() => undefined);
  const tick = useCallback(
    (now: number) => {
      const s = sim.current;
      s.raf = 0;
      if (s.drag) {
        return;
      }
      const dt = s.last ? Math.min((now - s.last) / 1000, 1 / 30) : 1 / 60;
      s.last = now;
      const state = { a: s.a, v: s.v };
      const settled = springStep(state, s.target, dt);
      s.a = settled ? s.target : state.a;
      s.v = settled ? 0 : state.v;
      paint();
      if (s.coast) {
        track();
      }
      if (settled) {
        s.last = 0;
        s.coast = false;
      } else {
        s.raf = requestAnimationFrame(loop.current);
      }
    },
    [paint, track]
  );
  loop.current = tick;

  /**
   * Turn the ring to a slice, the short way round from where it would come to
   * rest on its own (a flick keeps going the way it was thrown).
   */
  const turnTo = useCallback(
    (index: number, rest = sim.current.a, coast = false) => {
      const s = sim.current;
      const goal = -(spans[index]?.mid ?? 0);
      s.target = rest + wrap(goal - rest);
      s.coast = coast;
      if (!coast) {
        const moved = index !== selectedRef.current;
        selectedRef.current = index;
        setSelected(index);
        if (moved) {
          onSelectRef.current?.(index);
        }
      }
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        s.a = s.target;
        s.v = 0;
        s.coast = false;
        paint();
        track();
        return;
      }
      if (!s.raf) {
        s.last = 0;
        s.raf = requestAnimationFrame(tick);
      }
    },
    [paint, spans, tick, track]
  );

  // New data keeps the same slice under the marker. A re-render with the same
  // numbers in a fresh array leaves a spin or drag in progress alone.
  useEffect(() => {
    const s = sim.current;
    const index = Math.max(0, Math.min(selectedRef.current, spans.length - 1));
    const goal = -(spans[index]?.mid ?? 0);
    if (Math.abs(wrap(goal - s.target)) < 0.001) {
      return;
    }
    s.a = goal;
    s.target = goal;
    s.v = 0;
    selectedRef.current = index;
    setSelected(index);
    paint();
  }, [spans, paint]);

  // Picked from outside the ring, such as from a list beside it.
  useEffect(() => {
    if (value !== undefined && value !== selectedRef.current && spans[value]) {
      turnTo(value);
    }
  }, [value, spans, turnTo]);

  useEffect(() => () => cancelAnimationFrame(sim.current.raf), []);

  const pointerAngle = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left - rect.width / 2;
    const y = event.clientY - rect.top - rect.height / 2;
    return (Math.atan2(x, -y) * 180) / Math.PI;
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const s = sim.current;
    if (s.drag || (event.pointerType === "mouse" && event.button !== 0)) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    cancelAnimationFrame(s.raf);
    s.raf = 0;
    s.v = 0;
    s.drag = {
      id: event.pointerId,
      angle: pointerAngle(event),
      time: event.timeStamp,
      moved: 0,
      x: event.clientX,
      y: event.clientY,
    };
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const s = sim.current;
    const drag = s.drag;
    if (!drag || drag.id !== event.pointerId) {
      return;
    }
    drag.moved = Math.max(
      drag.moved,
      Math.hypot(event.clientX - drag.x, event.clientY - drag.y)
    );
    if (drag.moved < TAP_SLOP) {
      return;
    }
    const angle = pointerAngle(event);
    const delta = wrap(angle - drag.angle);
    const dt = Math.max((event.timeStamp - drag.time) / 1000, 1 / 240);
    s.a += delta;
    // Smoothed angular speed, for the flick on release.
    s.v = s.v * 0.6 + (delta / dt) * 0.4;
    drag.angle = angle;
    drag.time = event.timeStamp;
    setDragging(true);
    paint();
    track();
  };

  const release = (event: PointerEvent<HTMLDivElement>) => {
    const s = sim.current;
    const drag = s.drag;
    if (!drag || drag.id !== event.pointerId) {
      return;
    }
    s.drag = null;
    setDragging(false);
    if (drag.moved < TAP_SLOP) {
      // A tap on the ring picks the slice under the finger; the middle is
      // only a readout.
      const rect = event.currentTarget.getBoundingClientRect();
      const r = Math.hypot(
        event.clientX - rect.left - rect.width / 2,
        event.clientY - rect.top - rect.height / 2
      );
      if (r > ((R - STROKE) / SIZE) * rect.width) {
        turnTo(sliceAt(spans, pointerAngle(event) - s.a));
      }
      return;
    }
    // A stale drag (held still before letting go) has no flick left in it.
    if (event.timeStamp - drag.time > 80) {
      s.v = 0;
    }
    s.v = Math.max(-1440, Math.min(1440, s.v));
    const rest = s.a + s.v * PROJECT;
    turnTo(sliceAt(spans, -rest), rest, true);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (categories.length === 0) {
      return;
    }
    const step: Record<string, number> = {
      ArrowRight: 1,
      ArrowDown: 1,
      ArrowLeft: -1,
      ArrowUp: -1,
    };
    let next: number | null = null;
    if (event.key in step) {
      next =
        (selected + step[event.key] + categories.length) % categories.length;
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = categories.length - 1;
    }
    if (next !== null) {
      event.preventDefault();
      turnTo(next);
    }
  };

  const current = categories[selected];
  const share = total && current ? (current.amount / total) * 100 : 0;

  return (
    <div
      className={cn(
        "w-full text-ink",
        className
      )}
    >
      <div
        aria-label={`${label}. Use the arrow keys to turn the ring.`}
        aria-valuemax={categories.length}
        aria-valuemin={1}
        aria-valuenow={selected + 1}
        aria-valuetext={
          current ? `${current.name}, ${format(current.amount)}` : ""
        }
        className={cn(
          "@container relative mx-auto aspect-square w-full max-w-[300px] touch-none select-none rounded-full",
          dragging ? "cursor-grabbing" : "cursor-grab",
          ringClassName
        )}
        onKeyDown={handleKeyDown}
        onLostPointerCapture={release}
        onPointerCancel={release}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={release}
        role="slider"
        tabIndex={0}
      >
        <svg
          aria-hidden="true"
          className="absolute inset-0 size-full"
          viewBox={`0 0 ${SIZE} ${SIZE}`}
        >
          {TICKS.map((deg) => {
            const major = deg % 30 === 0;
            const [x0, y0] = polar(deg, major ? 110 : 112);
            const [x1, y1] = polar(deg, 116);
            return (
              <line
                className={major ? "stroke-ink/40" : "stroke-tick"}
                key={deg}
                strokeWidth="1"
                x1={x0.toFixed(2)}
                x2={x1.toFixed(2)}
                y1={y0.toFixed(2)}
                y2={y1.toFixed(2)}
              />
            );
          })}
          <g ref={ringRef} transform={`rotate(${sim.current.a} ${C} ${C})`}>
            {spans.map((span, i) => {
              const category = categories[i];
              const on = i === selected;
              return (
                <path
                  className={cn(
                    "transition-[stroke-width,opacity] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]",
                    category.stroke,
                    !on && "opacity-55"
                  )}
                  d={arc(span.from + GAP / 2, span.to - GAP / 2)}
                  fill="none"
                  key={category.name}
                  strokeWidth={on ? STROKE + 8 : STROKE}
                />
              );
            })}
          </g>
          {/* The marker the ring turns slices to. */}
          <path
            className="fill-ink"
            d={`M${C - 6} 1 L${C + 6} 1 L${C} 10 Z`}
          />
        </svg>

        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <div
            className="max-w-[50%] starting:translate-y-1 starting:opacity-0 transition-[opacity,translate] duration-200 ease-out"
            key={current?.name}
          >
            {/* The type scales with the ring, so a small ring keeps each line on one line. */}
            <p className="text-balance text-[clamp(11px,5.2cqw,13px)] text-muted leading-tight">
              {current?.name}
            </p>
            <p className="mt-1 font-semibold text-[clamp(20px,13cqw,32px)] leading-none tracking-[-0.04em] tabular-nums">
              {current ? format(current.amount) : ""}
            </p>
            <p className="mt-1.5 text-[clamp(11px,5.2cqw,13px)] text-muted leading-tight">
              {current?.note ?? `${share.toFixed(0)}% of the total`}
            </p>
          </div>
        </div>
      </div>

      {legend && (
        <ul className="mt-6 border-rule border-b">
          {categories.map((category, i) => (
            <li className="border-rule border-t" key={category.name}>
              <button
                aria-pressed={i === selected}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2.5 py-2.5 text-left text-[14px] transition-colors duration-150 ease-out",
                  i === selected ? "text-ink" : "text-muted hover:text-ink"
                )}
                onClick={() => turnTo(i)}
                type="button"
              >
                <span
                  aria-hidden="true"
                  className={cn("h-3 w-[3px] shrink-0", category.dot)}
                />
                <span className="min-w-0 flex-1 truncate">{category.name}</span>
                <span className="font-mono text-[13px]">
                  {format(category.amount)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

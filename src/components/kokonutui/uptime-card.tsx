"use client";

/**
 * @author: @dorianbaffier
 * @description: Uptime Card
 * @version: 1.0.0
 * @date: 2026-10-15
 * @license: MIT
 * @website: https://kokonutui.com
 * @github: https://github.com/kokonut-labs/kokonutui
 */

import { X } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";

// How much wider the bar under the pointer gets, and how far the swell
// spreads, in bars.
const MAGNIFY = 5;
const SPREAD = 2.4;
// Bars ease toward their width at this rate, per second.
const EASE = 18;

export interface UptimeCell {
  /** Bar height, 0 to 1, or null for a slice with nothing in it. */
  level: number | null;
  /** How much of the bar is marked, from the top, 0 to 1. */
  marked?: number;
}

export interface UptimeRow {
  name: string;
  icon?: ReactNode;
  /** The row's figure over the whole span. */
  value: string;
  /** Oldest first, the same count in every row. */
  cells: UptimeCell[];
}

export interface UptimeCardProps {
  /** Says what the bars are, for a screen reader. */
  label: string;
  rows: UptimeRow[];
  /** One line on a bar, or on the whole span when none is picked. */
  describe: (index: number | null) => ReactNode;
  startLabel: string;
  endLabel: string;
  /** What a click on a bar opens under the rows. */
  renderDetail?: (index: number) => ReactNode;
  className?: string;
}

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));

/** Target widths: a swell around the focus, flat without one. */
function swell(count: number, focus: number | null, out: Float64Array) {
  for (let i = 0; i < count; i++) {
    out[i] =
      focus === null
        ? 1
        : 1 + MAGNIFY * Math.exp(-(((i - focus) / SPREAD) ** 2));
  }
  return out;
}

/** The bar under x (0 to 1) when bars have these widths. */
function barAt(weights: Float64Array, x: number) {
  let total = 0;
  for (const w of weights) {
    total += w;
  }
  let at = x * total;
  for (let i = 0; i < weights.length; i++) {
    at -= weights[i];
    if (at <= 0) {
      return i;
    }
  }
  return weights.length - 1;
}

export default function UptimeCard({
  label,
  rows,
  describe,
  startLabel,
  endLabel,
  renderDetail,
  className,
}: UptimeCardProps) {
  const days = rows[0]?.cells.length ?? 0;
  const [active, setActive] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const barsRef = useRef<HTMLDivElement>(null);
  const sim = useRef({
    weights: new Float64Array(days).fill(1),
    target: new Float64Array(days).fill(1),
    focus: null as number | null,
    raf: 0,
    last: 0,
    reduceMotion: false,
  });
  if (sim.current.weights.length !== days) {
    sim.current.weights = new Float64Array(days).fill(1);
    sim.current.target = new Float64Array(days).fill(1);
  }

  // Widths are written straight to the bars, one flex-grow per bar.
  const paint = useCallback(() => {
    const nodes = barsRef.current?.querySelectorAll<HTMLElement>("[data-row]");
    const { weights } = sim.current;
    for (const row of nodes ?? []) {
      const bars = row.children;
      for (let i = 0; i < bars.length; i++) {
        (bars[i] as HTMLElement).style.flexGrow = weights[i].toFixed(3);
      }
    }
  }, []);

  // The next frame always runs the newest tick, so figures that change halfway
  // through a movement are drawn at once.
  const loop = useRef<FrameRequestCallback>(() => undefined);
  const tick = useCallback(
    (now: number) => {
      const s = sim.current;
      s.raf = 0;
      const dt = s.last ? Math.min((now - s.last) / 1000, 1 / 30) : 1 / 60;
      s.last = now;
      const k = 1 - Math.exp(-EASE * dt);
      let moving = false;
      for (let i = 0; i < s.weights.length; i++) {
        const gap = s.target[i] - s.weights[i];
        if (Math.abs(gap) > 0.002) {
          s.weights[i] += gap * k;
          moving = true;
        } else {
          s.weights[i] = s.target[i];
        }
      }
      paint();
      if (moving) {
        s.raf = requestAnimationFrame(loop.current);
      } else {
        s.last = 0;
      }
    },
    [paint]
  );
  loop.current = tick;

  const focusOn = useCallback(
    (focus: number | null) => {
      const s = sim.current;
      s.focus = focus;
      swell(s.weights.length, focus, s.target);
      if (s.reduceMotion) {
        s.weights.set(s.target);
        paint();
      } else if (!s.raf) {
        s.raf = requestAnimationFrame(tick);
      }
    },
    [paint, tick]
  );

  useEffect(() => {
    const s = sim.current;
    s.reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    return () => cancelAnimationFrame(s.raf);
  }, []);

  /** The day under the pointer, found against the swollen layout. */
  const dayAt = (clientX: number) => {
    const rect = barsRef.current?.getBoundingClientRect();
    if (!rect) {
      return 0;
    }
    const x = clamp((clientX - rect.left) / rect.width, 0, 1);
    const probe = new Float64Array(days);
    let day = Math.round(x * (days - 1));
    // Centre the swell on the bar that ends up under the pointer.
    for (let pass = 0; pass < 3; pass++) {
      day = barAt(swell(days, day, probe), x);
    }
    return day;
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (
      event.pointerType !== "mouse" &&
      !event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      return;
    }
    const day = dayAt(event.clientX);
    // Most moves stay on the same bar: skip the re-render and the retarget.
    if (day === active) {
      return;
    }
    setActive(day);
    focusOn(day);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    if (event.pointerType !== "mouse") {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const day = dayAt(event.clientX);
    setActive(day);
    focusOn(day);
  };

  const handleClick = () => {
    if (active !== null) {
      setPinned((p) => (p === active ? null : active));
    }
  };

  const leave = () => {
    setActive(null);
    focusOn(pinned);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = active ?? pinned ?? days - 1;
    const moves: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      Home: -days,
      End: days,
    };
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setPinned((p) => (p === from ? null : from));
      return;
    }
    if (event.key === "Escape") {
      setPinned(null);
      setActive(null);
      focusOn(null);
      return;
    }
    const move = moves[event.key];
    if (move === undefined) {
      return;
    }
    event.preventDefault();
    const day = clamp(from + move, 0, days - 1);
    setActive(day);
    focusOn(day);
  };

  const shownDay = active ?? pinned;
  // The log keeps showing the last pinned day while it collapses.
  const lastPinned = useRef<number | null>(null);
  if (pinned !== null) {
    lastPinned.current = pinned;
  }
  const logDay = pinned ?? lastPinned.current;
  const summary = describe(shownDay);

  return (
    <div className={cn("w-full select-none text-ink", className)}>
      <div aria-live="polite" className="min-h-6 text-[14px] text-muted">
        {summary}
      </div>

      <div
        aria-label={`${label}. Use the arrow keys to move between bars and Enter to open one.`}
        aria-valuemax={days}
        aria-valuemin={1}
        aria-valuenow={(shownDay ?? days - 1) + 1}
        className="mt-4 cursor-pointer touch-pan-y"
        onBlur={() => {
          if (active !== null) {
            leave();
          }
        }}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onLostPointerCapture={(event) => {
          // A touch's implicit capture on the bar it started on moves to this
          // element on pointerdown; that bubbling event is not the end.
          if (event.target === event.currentTarget) {
            leave();
          }
        }}
        onPointerDown={handlePointerDown}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") {
            leave();
          }
        }}
        onPointerMove={handlePointerMove}
        ref={barsRef}
        role="slider"
        tabIndex={0}
      >
        {rows.map((row, at) => (
          <div className={cn(at > 0 && "mt-5")} key={row.name}>
            <div className="mb-2 flex items-center justify-between gap-3 text-[14px]">
              <span className="flex items-center gap-2">
                {row.icon}
                {row.name}
              </span>
              <span className="font-mono text-[13px]">{row.value}</span>
            </div>
            <div className="flex h-11 gap-px sm:gap-[2px]" data-row>
              {row.cells.map((cell, day) => {
                const lit = day === shownDay;
                return (
                  <div
                    className={cn(
                      "flex h-full min-w-0 basis-0 items-end transition-opacity duration-150 ease-out",
                      shownDay !== null && !lit && "opacity-45"
                    )}
                    // biome-ignore lint/suspicious/noArrayIndexKey: one bar per slice of time, never reordered
                    key={day}
                    style={{ flexGrow: 1 }}
                  >
                    {cell.level === null ? (
                      <div className="h-[2px] w-full bg-tick" />
                    ) : (
                      <div
                        className="flex w-full flex-col gap-px overflow-hidden rounded-[2px]"
                        style={{ height: `${Math.max(8, cell.level * 100)}%` }}
                      >
                        {cell.marked ? (
                          <div
                            className="min-h-[3px] shrink-0 bg-accent"
                            style={{ height: `${cell.marked * 100}%` }}
                          />
                        ) : null}
                        <div className="w-full flex-1 bg-ink/60" />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
        <div className="mt-2 flex justify-between text-[13px] text-faint">
          <span>{startLabel}</span>
          <span>{endLabel}</span>
        </div>
      </div>

      {/* A pinned bar opens its detail. */}
      {renderDetail && (
        <div
          className={cn(
            "grid transition-[grid-template-rows,opacity] duration-[260ms] ease-[cubic-bezier(0.23,1,0.32,1)]",
            pinned === null
              ? "grid-rows-[0fr] opacity-0"
              : "grid-rows-[1fr] opacity-100"
          )}
          inert={pinned === null}
        >
          <div className="overflow-hidden">
            {logDay !== null && logDay < days && (
              <div className="relative mt-5 border-rule border-t pt-4 pr-9">
                {renderDetail(logDay)}
                <button
                  aria-label="Close"
                  className="absolute top-3 right-0 cursor-pointer rounded-full p-1.5 text-muted transition-colors duration-150 ease-out hover:bg-wash hover:text-ink"
                  onClick={() => {
                    setPinned(null);
                    focusOn(null);
                  }}
                  type="button"
                >
                  <X aria-hidden className="size-4" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

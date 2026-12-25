"use client";

import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { SegmentedControl, type SegOption } from "@/components/ui/InferencacheUI";
import { useReducedMotion, useRoll, useSeen } from "@/lib/motion";
import { added, adviceFor, COMPACTED, CONTEXT, READ_RATE, turnCost, TURNS, WRITE_RATE } from "@/lib/session-model";
import { cn } from "@/lib/utils";

/**
 * One session as a skyline. Each tower is a turn and each block is 5k tokens of context. Drag a break along it: past
 * five minutes the cache expires, and the tower after the break is stored again from the ground up.
 */

type Break = "4" | "6";
const BREAKS: readonly SegOption<Break>[] = [
  { id: "4", label: "4 minutes" },
  { id: "6", label: "6 minutes" },
];

/** The peak, right before the agent compacts. */
const PEAK = COMPACTED - 2;
const BLOCK = 5;
const blocks = (thousands: number) => Math.max(1, Math.round(thousands / BLOCK));

/** Notes on the towers. Those on the way up reach left, over shorter towers, so they never cover one. */
const NOTES = [
  { turn: 9, text: "48 KB file read", side: "left" },
  { turn: 19, text: "3 failed tries", side: "left" },
  { turn: COMPACTED, text: "Compacted", side: "right" },
] as const;

export function SessionSkyline() {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const [after, setAfter] = useState(PEAK);
  const [length, setLength] = useState<Break>("6");
  const seen = useSeen(root, 0.5);
  const still = useReducedMotion();

  // The first time it is seen, the break walks up to the peak by itself, to show that it moves.
  useEffect(() => {
    if (!seen || still || touched.current) return;
    const began = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      if (touched.current) return;
      const part = Math.min(1, Math.max(0, (now - began) / 1900));
      setAfter(Math.round(4 + (PEAK - 4) * (part < 0.5 ? 2 * part * part : 1 - (2 - 2 * part) ** 2 / 2)));
      if (part < 1) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [seen, still]);

  const expired = length === "6";
  const cost = turnCost(after + 1, expired), warm = turnCost(after + 1, false);
  const rolled = useRoll(cost, 260);
  const cents = (dollars: number) => `$${dollars.toFixed(2)}`;

  return (
    <section aria-labelledby={`${id}-heading`} className="ic-screen py-16 sm:py-24 lg:flex lg:flex-col lg:justify-center">
      <div className="mb-10 max-w-2xl lg:mb-8">
        <h2
          id={`${id}-heading`}
          className="text-[clamp(1.95rem,4.2vw,3.25rem)] font-semibold leading-[1.02] tracking-[-0.04em] text-balance text-ink"
        >
          Know when to take a break
        </h2>
        <p className="mt-3.5 text-[16.5px] leading-relaxed text-pretty text-muted sm:text-[17.5px]">
          Agents resend the whole session with every prompt. Drag the break along this one to see what coming back would cost.
        </p>
      </div>

      <div ref={root} className="ic-bento-frame grid grid-cols-1 gap-px lg:grid-cols-[300px_minmax(0,1fr)]">
        <div className="flex flex-col gap-7 bg-paper p-6 sm:p-8 lg:justify-between">
          <div>
            <p className="mb-2 text-[13.5px] text-muted">You step away for</p>
            <SegmentedControl
              options={BREAKS}
              value={length}
              onChange={(next) => {
                touched.current = true;
                setLength(next);
              }}
              ariaLabel="How long you step away"
              mode="radiogroup"
            />
          </div>

          <div>
            <p className="text-[13.5px] text-muted">Your next prompt costs</p>
            <p
              className={cn(
                "mt-1 text-[64px] font-semibold leading-none tracking-[-0.05em] tabular-nums transition-colors duration-200",
                expired ? "text-accent" : "text-ink"
              )}
            >
              {cents(rolled)}
            </p>
            <p className="mt-3 text-[14.5px] leading-snug text-muted">
              {expired ? (
                <>
                  It would be <span className="font-medium text-ink tabular-nums">{cents(warm)}</span> within 5 minutes.
                </>
              ) : (
                "The cache is still warm, so most of it is read at a tenth of the price."
              )}
            </p>
          </div>

          <p className="text-[14.5px] leading-relaxed text-ink lg:min-h-[7em]">
            {expired ? adviceFor(after) : "Back within 5 minutes, it hardly matters where you stop."}
          </p>
        </div>

        <div className="min-w-0 bg-paper p-4 pt-6 sm:p-8">
          <div className="ic-skyline" style={{ "--turns": TURNS, "--after": after } as CSSProperties}>
            <span className="ic-skyline-limit" style={{ bottom: `calc(${blocks(160)} * var(--block))` }}>
              160k tokens
            </span>

            {CONTEXT.map((size, index) => {
              const turn = index + 1;
              const cold = expired && turn === after + 1;
              const note = NOTES.find((item) => item.turn === turn);
              return (
                <div
                  key={turn}
                  aria-hidden="true"
                  className="ic-tower"
                  data-after={turn > after || undefined}
                  style={{ "--blocks": blocks(size), "--new": blocks(added(turn)) } as CSSProperties}
                >
                  <span className="ic-tower-blocks" data-cold={cold || undefined} />
                  {note && (
                    <span className="ic-tower-note" data-side={note.side}>
                      {note.text}
                    </span>
                  )}
                </div>
              );
            })}

            <input
              type="range"
              min={0}
              max={TURNS}
              value={after}
              aria-label="Take the break after turn"
              aria-valuetext={`After turn ${after} of ${TURNS}. The next prompt costs ${cents(cost)}.`}
              onChange={(event) => {
                touched.current = true;
                setAfter(Math.min(TURNS - 1, Math.max(1, Number(event.target.value))));
              }}
              className="ic-skyline-input"
            />
            <div aria-hidden="true" className="ic-break" data-cold={expired || undefined}>
              <span className="ic-break-label">{length} min</span>
              <span className="ic-break-grip" />
            </div>
          </div>

          <div className="mt-3 flex justify-between font-mono text-[11px] text-faint">
            <span>Turn 1</span>
            <span>Turn {TURNS}</span>
          </div>

          <ul className="mt-5 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px] text-muted">
            <Key swatch="bg-ink/30">Read from the cache</Key>
            <Key swatch="bg-signal">New this turn</Key>
            <Key swatch="bg-accent">Stored all over again</Key>
          </ul>
        </div>
      </div>

      <p className="mt-3 px-1 text-[12.5px] leading-relaxed text-faint">
        Example session. Each block is 5k tokens. Input only, at Sonnet 4.x list prices: ${READ_RATE.toFixed(2)} per million tokens
        read from the cache and ${WRITE_RATE.toFixed(2)} stored.
      </p>
    </section>
  );
}

function Key({ swatch, children }: { swatch: string; children: string }) {
  return (
    <li className="flex items-center gap-2">
      <span aria-hidden="true" className={cn("size-2 rounded-[2px]", swatch)} />
      {children}
    </li>
  );
}

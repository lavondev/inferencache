"use client";

import { useEffect, useId, useMemo, useRef, useState, type ComponentType, type SVGProps } from "react";
import { AntigravityLogo, ClaudeLogo, CodexLogo } from "@/components/AgentLogos";
import { CAUSES, FLOWS, lineCount, usd, wasted, type AgentId, type CauseId, type Flow } from "@/data/example-waste";
import { useRoll, useSeen } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * Traces the hero's example waste from each agent to what caused it. Every line stands for about $3, so a thicker
 * bundle is a bigger cost. Switching a fix on turns its lines from waste to money kept.
 */

const AGENTS: readonly { id: AgentId; name: string; icon: ComponentType<SVGProps<SVGSVGElement>> }[] = [
  { id: "claude", name: "Claude Code", icon: ClaudeLogo },
  { id: "codex", name: "Codex", icon: CodexLogo },
  { id: "antigravity", name: "Antigravity", icon: AntigravityLogo },
];

interface Span {
  at: number;
  size: number;
}
/** Where everything sits, measured along the edges the lines leave from and arrive at. */
interface Layout {
  sideways: boolean;
  length: number;
  breadth: number;
  agents: Span[];
  causes: Span[];
}
interface Wire {
  key: string;
  agent: AgentId;
  cause: CauseId;
  d: string;
  /** Its place in its own bundle, for staggering. */
  order: number;
}

const CORNER = 5;
const EDGE = 12;

/** Where a box's first line meets it. "place" runs from 0, the near end of the box, to 1, the far end. */
const firstPort = (span: Span, place: number, lines: number, step: number) =>
  span.at + EDGE + (span.size - 2 * EDGE - (lines - 1) * step) * place;

function route({ sideways, length, agents, causes }: Layout): Wire[] {
  const counts = FLOWS.map((flow) => lineCount(flow.cents));
  const sum = (test: (index: number) => boolean) => counts.reduce((total, count, i) => total + (test(i) ? count : 0), 0);

  const leaving = AGENTS.map((a) => sum((f) => FLOWS[f].agent === a.id));
  const arriving = CAUSES.map((c) => sum((f) => FLOWS[f].cause === c.id));
  // As far apart as the biggest bundle's box allows.
  const step = Math.min(4, ...agents.map((span, i) => (span.size - 2 * EDGE) / Math.max(1, leaving[i] - 1)));

  // The outer boxes line up end to end. Stacked, the middle two sit right across from each other, so their lines keep
  // to opposite sides.
  const from = AGENTS.map((_, i) => firstPort(agents[i], [0, sideways ? 0.5 : 1, 1][i], leaving[i], step));
  const to = CAUSES.map((_, i) => firstPort(causes[i], [0, sideways ? 0.5 : 0, 1][i], arriving[i], step));

  const bundles = FLOWS.map((flow, i) => {
    const a = AGENTS.findIndex((agent) => agent.id === flow.agent), c = CAUSES.findIndex((cause) => cause.id === flow.cause);
    const start = from[a], end = to[c];
    from[a] += counts[i] * step;
    to[c] += counts[i] * step;
    return { flow, lines: counts[i], start, end, straight: Math.abs(start - end) < 1 };
  });

  // Each bundle that turns gets its own lanes. Those heading back up turn between the others, so bundles cross
  // squarely and never run on top of each other.
  const rank = (b: (typeof bundles)[number]) => (b.end < b.start ? 1 : b.flow.agent === AGENTS[0].id ? 0 : 2);
  const turning = bundles.filter((b) => !b.straight).sort((a, b) => rank(a) - rank(b));
  const gap = sideways ? 22 : 9;
  const width = turning.reduce((total, b) => total + (b.lines - 1) * step, 0) + (turning.length - 1) * gap;
  const lanes = new Map<Flow, number>();
  let lane = (length - width) / 2;
  for (const b of turning) {
    lanes.set(b.flow, lane);
    lane += (b.lines - 1) * step + gap;
  }

  return bundles.flatMap(({ flow, lines, start, end, straight }) => {
    const first = lanes.get(flow) ?? 0;
    return Array.from({ length: lines }, (_, k): Wire => {
      const a = start + k * step, b = end + k * step;
      // The outer line of a bend turns last, which keeps the bundle parallel through both corners.
      const turn = first + (b > a ? lines - 1 - k : k) * step;
      const r = Math.min(CORNER, Math.abs(b - a) / 2), way = Math.sign(b - a);
      const at = (along: number, side: number) => (sideways ? `${along} ${side}` : `${side} ${along}`);
      const d = straight
        ? `M${at(0, a)}L${at(length, a)}`
        : `M${at(0, a)}L${at(turn - r, a)}Q${at(turn, a)} ${at(turn, a + way * r)}L${at(turn, b - way * r)}Q${at(turn, b)} ${at(turn + r, b)}L${at(length, b)}`;
      return { key: `${flow.agent}-${flow.cause}-${k}`, agent: flow.agent, cause: flow.cause, d, order: k };
    });
  });
}

export function WasteMap() {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const agentList = useRef<HTMLUListElement>(null);
  const causeList = useRef<HTMLUListElement>(null);
  const [layout, setLayout] = useState<Layout>();
  const [fixed, setFixed] = useState<readonly CauseId[]>([]);
  const [focus, setFocus] = useState<{ agent?: AgentId; cause?: CauseId }>({});
  const seen = useSeen(root);

  useEffect(() => {
    const el = root.current, from = agentList.current, to = causeList.current;
    if (!el || !from || !to) return;
    const measure = () => {
      const frame = el.getBoundingClientRect(), a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
      const sideways = b.left >= a.right;
      const spans = (list: HTMLElement) =>
        Array.from(list.children, (child): Span => {
          const box = child.getBoundingClientRect();
          return sideways ? { at: box.top - frame.top, size: box.height } : { at: box.left - frame.left, size: box.width };
        });
      setLayout({
        sideways,
        length: sideways ? b.left - a.right : b.top - a.bottom,
        breadth: sideways ? frame.height : frame.width,
        agents: spans(from),
        causes: spans(to),
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(to);
    return () => observer.disconnect();
  }, []);

  const wires = useMemo(() => (layout ? route(layout) : []), [layout]);
  const kept = fixed.reduce((sum, cause) => sum + wasted({ cause }), 0);
  const left = useRoll(wasted() - kept), saved = useRoll(kept);
  const quiet = (wire: Wire) => (focus.agent && wire.agent !== focus.agent) || (focus.cause && wire.cause !== focus.cause);
  const toggle = (cause: CauseId) => setFixed((all) => (all.includes(cause) ? all.filter((c) => c !== cause) : [...all, cause]));

  return (
    <section aria-labelledby={`${id}-heading`} className="ic-screen py-16 sm:py-24 lg:flex lg:flex-col lg:justify-center">
      <div className="mb-10 max-w-2xl lg:mb-8">
        <h2
          id={`${id}-heading`}
          className="text-[clamp(1.95rem,4.2vw,3.25rem)] font-semibold leading-[1.02] tracking-[-0.04em] text-balance text-ink"
        >
          Where the {usd(wasted())} went
        </h2>
        <p className="mt-3.5 text-[16.5px] leading-relaxed text-pretty text-muted sm:text-[17.5px]">
          The example audit above, traced from each agent to the cause. Switch on a fix to see how much of it you could keep.
        </p>
      </div>

      <div className="overflow-hidden rounded-[24px] ring-1 ring-rule">
        <div
          ref={root}
          className="relative grid gap-y-[168px] p-4 sm:p-8 lg:grid-cols-[200px_minmax(0,410px)] lg:justify-between lg:gap-y-0"
        >
          <ul ref={agentList} className="grid grid-cols-3 gap-2 lg:grid-cols-1 lg:grid-rows-[2fr_1fr_1fr] lg:gap-4">
            {AGENTS.map(({ id: agent, name, icon: Icon }) => (
              <li
                key={agent}
                onPointerEnter={() => setFocus({ agent })}
                onPointerLeave={() => setFocus({})}
                className="flex min-w-0 flex-col justify-center gap-2 rounded-2xl bg-card p-3 ring-1 ring-rule lg:flex-row lg:items-center lg:justify-start lg:gap-4 lg:px-5 lg:py-3"
              >
                <Icon className="size-5 shrink-0 text-ink lg:size-6" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="truncate text-[12px] tracking-[-0.01em] text-muted lg:text-[14px]">{name}</p>
                  <p className="font-mono text-[13px] font-medium text-ink tabular-nums lg:text-[17px]">{usd(wasted({ agent }))}</p>
                </div>
              </li>
            ))}
          </ul>

          <ul ref={causeList} className="grid grid-cols-3 gap-2 lg:grid-cols-1 lg:gap-4">
            {CAUSES.map((cause) => {
              const on = fixed.includes(cause.id);
              return (
                <li key={cause.id} className="grid min-w-0">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={`Fix ${cause.title.toLowerCase()}, ${usd(wasted({ cause: cause.id }))}`}
                    aria-describedby={`${id}-${cause.id}`}
                    onClick={() => toggle(cause.id)}
                    onPointerEnter={(event) => event.pointerType === "mouse" && setFocus({ cause: cause.id })}
                    onPointerLeave={() => setFocus({})}
                    className="grid cursor-pointer content-between gap-x-4 gap-y-3 rounded-2xl bg-card px-2.5 py-3 text-left ring-1 ring-rule transition-shadow duration-150 hover:ring-line-active focus-visible:rounded-2xl lg:grid-cols-[minmax(0,1fr)_auto] lg:content-center lg:gap-y-1.5 lg:px-5 lg:py-3"
                  >
                    <span className="text-[12px] leading-tight font-semibold tracking-[-0.02em] text-ink lg:text-[16px]">
                      <span className="lg:hidden">{cause.short}</span>
                      <span className="max-lg:hidden">{cause.title}</span>
                    </span>
                    <span
                      className={cn(
                        "font-mono text-[13px] font-medium tabular-nums transition-colors duration-300 lg:text-right lg:text-[15px]",
                        on ? "text-signal-text" : "text-accent"
                      )}
                    >
                      {usd(wasted({ cause: cause.id }))}
                    </span>
                    <span className="text-[13.5px] leading-snug text-pretty text-muted max-lg:hidden">
                      {cause.why}
                      <span className="mt-1 block text-ink">{cause.fix}</span>
                    </span>
                    <Switch on={on} />
                  </button>
                </li>
              );
            })}
          </ul>

          {layout && (
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute overflow-visible"
              style={
                layout.sideways
                  ? { left: "calc(2rem + 200px)", top: 0, width: layout.length, height: layout.breadth }
                  : { left: 0, top: "var(--wires-top)", width: layout.breadth, height: layout.length }
              }
              ref={(node) => {
                // On a phone the lines start wherever the row of agents happens to end.
                const list = agentList.current;
                if (node && list) node.style.setProperty("--wires-top", `${list.offsetTop + list.offsetHeight}px`);
              }}
            >
              {wires.map((wire, index) => {
                const on = fixed.includes(wire.cause);
                return (
                  <g key={wire.key} className="ic-wire" data-kept={on || undefined} data-quiet={quiet(wire) || undefined}>
                    <path
                      d={wire.d}
                      pathLength={100}
                      style={{ strokeDashoffset: seen ? 0 : 100, transitionDelay: `${wire.order * 9}ms, ${wire.order * 14}ms, 0ms` }}
                    />
                    {seen && !on && index % 3 === 0 && (
                      <path d={wire.d} pathLength={100} className="ic-wire-pulse" style={{ animationDelay: `${1 + ((index * 7) % 26) / 9}s` }} />
                    )}
                  </g>
                );
              })}
            </svg>
          )}
        </div>

        <dl className="grid gap-3 border-t border-rule px-4 py-4 text-[13.5px] leading-snug sm:px-8 lg:hidden">
          {CAUSES.map((cause) => (
            <div key={cause.id}>
              <dt className="font-medium text-ink">{cause.title}</dt>
              <dd id={`${id}-${cause.id}`} className="mt-0.5 text-muted">
                {cause.why} {cause.fix}
              </dd>
            </div>
          ))}
        </dl>

        <p className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t border-rule bg-wash px-4 py-3 font-mono text-[11.5px] tabular-nums sm:px-8">
          <span className="text-muted">Each line is about $3</span>
          <span className="flex gap-x-5">
            {kept > 0 && <span className="text-signal-text">up to {usd(saved)} kept</span>}
            <span className={left > 0.5 ? "text-accent" : "text-faint"}>{usd(Math.max(0, left))} wasted</span>
          </span>
        </p>
      </div>
    </section>
  );
}

function Switch({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative block h-5 w-9 self-end rounded-full transition-colors duration-200 lg:justify-self-end",
        on ? "bg-signal" : "bg-ink/20"
      )}
    >
      <span
        className={cn(
          "absolute top-0.5 left-0.5 size-4 rounded-full transition-transform duration-200 ease-[var(--ease)]",
          on ? "translate-x-4 bg-paper" : "bg-ink"
        )}
      />
    </span>
  );
}

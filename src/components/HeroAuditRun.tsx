"use client";

import { Check } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentType, type SVGProps } from "react";
import { AntigravityLogo, ClaudeLogo, CodexLogo } from "@/components/AgentLogos";
import { cn } from "@/lib/utils";

/**
 * The hero's example audit: each agent's logs are read and checked step by step, timers and counts climb, and the waste
 * each check finds adds up at the foot of the card. The figures are an example, and the card says so.
 *
 * The card opens on the finished audit, so a visitor who glances (or a reader without scripts) sees the results, not a
 * row of zeros; after a short hold the run replays from the start.
 */

interface Step {
  label: string;
  /** Seconds the step takes in the replay. */
  secs: number;
  /** Tokens the step works through. */
  tokens?: number;
  /** Sessions the step reads, for the running count at the foot. */
  sessions?: number;
  /** Dollars of waste the step finds. */
  waste?: number;
}

interface Agent {
  name: string;
  source: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  /** Seconds into the run that the agent's first step begins. */
  start: number;
  steps: readonly Step[];
}

const AGENTS: readonly Agent[] = [
  {
    name: "Claude Code",
    source: "~/.claude/projects",
    icon: ClaudeLogo,
    start: 0,
    steps: [
      { label: "Read 268 sessions", secs: 1.9, tokens: 41_200_000, sessions: 268 },
      { label: "Check for unused tools", secs: 2.2, tokens: 38_600_000 },
      { label: "Wasted after long pauses", secs: 1.3, waste: 97.48 },
    ],
  },
  {
    name: "Codex",
    source: "~/.codex/sessions",
    icon: CodexLogo,
    start: 0.7,
    steps: [
      { label: "Read 96 sessions", secs: 1.5, tokens: 12_600_000, sessions: 96 },
      { label: "Look for failed commands", secs: 2.6, tokens: 2_400_000 },
      { label: "Wasted on repeat failures", secs: 1.8, waste: 25.65 },
    ],
  },
  {
    name: "Antigravity",
    source: "~/.gemini/antigravity/brain",
    icon: AntigravityLogo,
    start: 1.6,
    steps: [
      { label: "Read 48 sessions", secs: 1.2, tokens: 6_100_000, sessions: 48 },
      { label: "Check for long pauses", secs: 2.5, tokens: 5_200_000 },
      { label: "Wasted on pauses and failures", secs: 1.9, waste: 18.4 },
    ],
  },
];

/** The three agents' marks, overlapping, for the row under the hero's buttons. */
export function AgentMarks() {
  return (
    <span className="flex -space-x-2" aria-hidden="true">
      {AGENTS.map(({ name, icon: Icon }) => (
        <span
          key={name}
          className="flex size-8 items-center justify-center rounded-full bg-card text-ink ring-2 ring-paper"
        >
          <Icon className="size-4" />
        </span>
      ))}
    </span>
  );
}

const TICK_MS = 100;
/** Ticks are tenths of a second, so step times stay exact. */
const ticks = (secs: number) => Math.round(secs * 10);
const agentEnd = (a: Agent) => ticks(a.start) + a.steps.reduce((sum, s) => sum + ticks(s.secs), 0);
const RUN = Math.max(...AGENTS.map(agentEnd));
/** How long the finished run stays up before it starts again. */
const HOLD = 36;
const STEP_COUNT = AGENTS.reduce((sum, a) => sum + a.steps.length, 0);

type State = "pending" | "running" | "done";

interface StepAt {
  step: Step;
  state: State;
  /** 0 to 1. */
  share: number;
  /** Tenths of a second spent on it so far. */
  spent: number;
}

function stepsAt(agent: Agent, tick: number): StepAt[] {
  let from = ticks(agent.start);
  return agent.steps.map((step) => {
    const length = ticks(step.secs);
    const spent = Math.min(Math.max(tick - from, 0), length);
    from += length;
    const state: State = spent >= length ? "done" : tick >= from - length ? "running" : "pending";
    return { step, state, share: spent / length, spent };
  });
}

const secs = (tenths: number) => `${(tenths / 10).toFixed(1)}s`;
const usd = (n: number) => `$${n.toFixed(2)}`;

function tokensText(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M tok`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k tok`;
  return `${Math.round(n)} tok`;
}

const REDUCED = "(prefers-reduced-motion: reduce)";

function useReducedMotion() {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(REDUCED);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(REDUCED).matches,
    () => false
  );
}

export function HeroAuditRun({ className }: { className?: string }) {
  const still = useReducedMotion();
  const [clock, setClock] = useState(RUN);
  const [paused, setPaused] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const onScreen = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      onScreen.current = entry.isIntersecting;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (still || paused) return;
    const id = window.setInterval(() => {
      // Nobody is watching: hold the frame rather than spend the run off-screen.
      if (!onScreen.current || document.hidden) return;
      setClock((prev) => (prev + 1 >= RUN + HOLD ? 0 : prev + 1));
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [still, paused]);

  const tick = still ? RUN : Math.min(clock, RUN);
  const finished = tick >= RUN;
  const agents = AGENTS.map((agent) => ({ agent, steps: stepsAt(agent, tick) }));
  const all = agents.flatMap((a) => a.steps);
  const done = all.filter((s) => s.state === "done").length;
  const sessions = Math.round(all.reduce((sum, s) => sum + (s.step.sessions ?? 0) * s.share, 0));
  const waste = all.reduce((sum, s) => sum + (s.step.waste ?? 0) * s.share, 0);

  let control: { label: string; act: () => void; pressed?: boolean } | null;
  if (still) control = null;
  else if (finished) control = { label: "Replay", act: () => (setClock(0), setPaused(false)) };
  else control = { label: paused ? "Resume" : "Pause", act: () => setPaused((p) => !p), pressed: paused };

  return (
    <section
      ref={ref}
      aria-label="Example report on three agents"
      className={cn("w-full overflow-hidden rounded-2xl bg-card text-left ring-1 ring-rule", className)}
    >
      <header className="flex items-center justify-between gap-3 border-b border-rule px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <p className="truncate text-[14px] font-medium tracking-[-0.01em] text-ink">Example report</p>
          <p className="font-mono text-[11px] text-faint tabular-nums">30 days · 3 agents · {secs(tick)}</p>
        </div>
        {control && (
          <button
            type="button"
            onClick={control.act}
            aria-pressed={control.pressed}
            className="shrink-0 rounded-md px-2.5 py-1 text-[12px] tracking-[-0.01em] text-muted ring-1 ring-rule transition-colors hover:bg-wash hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
          >
            {control.label}
          </button>
        )}
      </header>

      <ol className="divide-y divide-rule">
        {agents.map(({ agent, steps }) => (
          <AgentRow key={agent.name} agent={agent} steps={steps} tick={tick} />
        ))}
      </ol>

      <footer className="flex items-center justify-between gap-3 border-t border-rule bg-wash px-4 py-3 font-mono text-[11.5px] tabular-nums sm:px-5">
        <span className="truncate text-muted">
          {done}/{STEP_COUNT} checks<span className="max-[379px]:hidden"> · {sessions} sessions</span>
        </span>
        <span className={cn("shrink-0", waste > 0 ? "text-accent" : "text-faint")}>{usd(waste)} wasted</span>
      </footer>
    </section>
  );
}

function AgentRow({ agent, steps, tick }: { agent: Agent; steps: readonly StepAt[]; tick: number }) {
  const Icon = agent.icon;
  const start = ticks(agent.start);
  const length = agentEnd(agent) - start;
  const spent = Math.min(Math.max(tick - start, 0), length);
  const state: State = tick < start ? "pending" : spent >= length ? "done" : "running";

  return (
    <li className="px-4 py-3.5 sm:px-5">
      <div className="flex items-center gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg text-ink ring-1 ring-rule">
          <Icon className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-medium tracking-[-0.01em] text-ink">{agent.name}</p>
          <p className="truncate font-mono text-[11px] text-faint max-[379px]:hidden">{agent.source}</p>
        </div>
        <span
          className={cn(
            "shrink-0 font-mono text-[11.5px] tabular-nums",
            state === "pending" ? "text-faint" : state === "running" ? "text-signal-text" : "text-muted"
          )}
        >
          {state === "pending" ? "queued" : `${state === "running" ? "running" : "done"} ${secs(spent)}`}
        </span>
      </div>

      <div className="mt-3 h-px w-full bg-rule" aria-hidden="true">
        <div
          className={cn("h-px transition-[width] duration-100 ease-linear", state === "done" ? "bg-muted" : "bg-signal")}
          style={{ width: `${(spent / length) * 100}%` }}
        />
      </div>

      <ul className="mt-3 space-y-2">
        {steps.map(({ step, state: s, share, spent: stepSpent }) => (
          <li
            key={step.label}
            className="grid grid-cols-[auto_minmax(0,1fr)_4.5rem] items-center gap-x-2.5 text-[12.5px] min-[380px]:grid-cols-[auto_minmax(0,1fr)_2.25rem_4.5rem]"
          >
            <Mark state={s} waste={step.waste !== undefined} />
            <span className={cn("truncate tracking-[-0.01em]", s === "pending" ? "text-faint" : "text-ink")}>
              {step.label}
            </span>
            <span className="text-right font-mono text-[11px] text-faint tabular-nums max-[379px]:hidden">
              {s === "pending" ? "—" : secs(stepSpent)}
            </span>
            <span
              className={cn(
                "text-right font-mono text-[11px] tabular-nums",
                step.waste !== undefined && share > 0 ? "text-accent" : "text-faint"
              )}
            >
              {step.waste !== undefined ? usd(step.waste * share) : tokensText((step.tokens ?? 0) * share)}
            </span>
          </li>
        ))}
      </ul>
    </li>
  );
}

function Mark({ state, waste }: { state: State; waste: boolean }) {
  if (state === "done") {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "ic-chip-in flex size-3.5 items-center justify-center rounded-full",
          waste ? "bg-accent text-accent-fg" : "bg-ink text-paper"
        )}
      >
        <Check className="size-2.5" strokeWidth={3.5} />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "block size-3.5 rounded-full",
        state === "running"
          ? "animate-spin border-[1.5px] border-rule border-t-signal motion-reduce:animate-none"
          : "border border-dashed border-faint"
      )}
    />
  );
}

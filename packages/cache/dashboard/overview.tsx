import { ArrowRight } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import LiquidGauge from "@/components/kokonutui/liquid-gauge";
import SpendingRing from "@/components/kokonutui/spending-ring";
import UptimeCard, { type UptimeRow } from "@/components/kokonutui/uptime-card";
import { cn } from "@/lib/utils";
import type { RangeKey } from "../src/dashboard-data";
import type { ToolReport, UsageData, WindowStatus } from "../src/usage";
import type { Finding } from "../src/usage-insights";
import { WindowBars } from "./chart";
import { FixDeck, FixDrawer } from "./fixes";
import {
  activePayloadStats,
  type ActionFix,
  type AgentFilter,
  breakCauses,
  buildActionPlan,
  compact,
  countOnce,
  type DiagCategory,
  type FindingTarget,
  findingKind,
  findingNote,
  findingTitle,
  fixForFinding,
  fmtDuration,
  fmtSharePct,
  int,
  KIND_LABEL,
  KIND_ORDER,
  matchesAgent,
  type Measure,
  plural,
  price,
  RANGE_META,
  rankFindings,
  shortDay,
  sliceSum,
  targetForFinding,
  timeSlices,
  type TimeSlice,
  type Unit,
  TOOL_META,
  type ShownFinding,
  type WasteFigures,
  wasteFor,
  when,
  workTokens,
} from "./model";
import { CopyButton, Drawer, DrawerPart, DrawerTitle, Facts, Hero, Note, Snippet, TextLink } from "./ui";
import { MeasureContext, measureOf, useMeasure } from "./unit";
import { AgentMark, CATEGORY_ICON, Cell, DotCount, MicroBars, MicroSplit, Odometer, Panel, Stack, trackLight } from "./visuals";

interface OverviewProps {
  data: UsageData;
  agent: AgentFilter;
  findingId: string | null;
  onFinding: (id: string | null) => void;
  onAgentChange: (next: AgentFilter) => void;
  onRangeChange: (next: RangeKey) => void;
  onJump: (target: FindingTarget) => void;
}

const TOP_FINDINGS = 6;

const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

export function OverviewView({ data, agent, findingId, onFinding, onAgentChange, onRangeChange, onJump }: OverviewProps) {
  const tools = useMemo(() => data.tools.filter((t) => t.found && matchesAgent(t.tool, agent)), [data.tools, agent]);
  const m = useMeasure();
  const plan = useMemo(() => buildActionPlan(data, agent, m.unit), [data, agent, m.unit]);
  const findings = useMemo(() => rankFindings(countOnce(data, m.unit).filter((f) => matchesAgent(f.tool, agent))), [data, agent, m.unit]);
  const slices = useMemo(() => timeSlices(data), [data]);
  const periods = useMemo(() => timeSlices(data, true), [data]);
  const allEvents = useMemo(() => wasteFor(data, "all", m.unit).events, [data, m.unit]);
  const [fixId, setFixId] = useState<string | null>(null);
  const { within } = RANGE_META[data.range.key];

  if (allEvents === 0) {
    const wider: RangeKey = data.range.key === "30d" || data.range.key === "3m" ? "3m" : "30d";
    return (
      <Hero
        lead="Nothing logged."
        body={`No agent turns in ${within}.`}
        aside={
          data.range.key !== "3m" && (
            <button type="button" onClick={() => onRangeChange(wider)} className="btn-primary h-11 px-5 text-[15px]">
              Show {RANGE_META[wider].within.replace(/^the /, "")}
            </button>
          )
        }
      />
    );
  }

  const view = `${data.range.key}-${agent}-${m.unit}`;

  return (
    <div className="space-y-5 sm:space-y-6">
      <Verdict data={data} agent={agent} slices={slices} periods={periods} onJump={onJump} />

      {(plan.length > 0 || findings.length > 0) && (
        <Panel className={cn(plan.length > 0 && findings.length > 0 && "lg:grid-cols-[24rem_minmax(0,1fr)]")}>
          {plan.length > 0 && (
            <Cell title="Fixes to make" note="Throw a card aside for the next one.">
              <FixDeck plan={plan} onOpen={setFixId} />
            </Cell>
          )}
          {findings.length > 0 && <Findings findings={findings} plan={plan} openId={findingId} onOpen={onFinding} onJump={onJump} />}
        </Panel>
      )}

      <Panel id="agents" aria-label="Agents" className="lg:grid-cols-2">
        <Agents data={data} tools={tools} slices={slices} agent={agent} onAgentChange={onAgentChange} />
        <CacheHealth key={view} data={data} tools={tools} slices={slices} agent={agent} />
        <Quota data={data} tools={tools} within={within} />
      </Panel>

      <FixDrawer
        plan={plan}
        openId={fixId}
        onOpen={setFixId}
        onEvidence={(fix) => {
          setFixId(null);
          onJump({
            page: "diagnostics",
            category: fix.category,
            sectionId: "evidence",
          });
        }}
      />
    </div>
  );
}

// ---- verdict -------------------------------------------------------------------------------------------------------

/** Everything the verdict shows for one agent, counted in one unit. */
interface Variant {
  agent: AgentFilter;
  unit: Unit;
  m: Measure;
  tools: ToolReport[];
  sums: WasteFigures;
  causes: WasteCause[];
  priced: boolean;
  /** The figure that rolls, when there is waste to count. */
  figure: string | null;
  /** The headline after the figure, or the whole headline when there is no figure. */
  title: string;
  body: string;
  signals: SignalCell[];
}

function buildVariant(data: UsageData, agent: AgentFilter, unit: Unit, slices: readonly TimeSlice[], within: string): Variant {
  const m = measureOf(unit);
  const tools = data.tools.filter((t) => t.found && matchesAgent(t.tool, agent));
  const sums = wasteFor(data, agent, unit);
  const { events, work, unpriced, waste } = sums;
  const workText = `${m.text(work)}${unpriced > 0 ? "+" : ""}`;
  const pricing = unit === "usd" ? ", at API list prices" : "";
  let figure: string | null = null;
  let title: string;
  let body: string;
  if (events === 0) {
    title = "Nothing logged";
    body = `No ${agent === "all" ? "agent" : TOOL_META[agent].name} turns in ${within}.`;
  } else if (unit === "usd" && unpriced === events) {
    title = `${plural(events, ["turn", "turns"])} without a price`;
    body = `The models used in ${within} are not in the price table yet, so waste can't be put in dollars. Switch to tokens to count it.`;
  } else if (waste <= 0) {
    title = "No waste found";
    body = `${workText} of work in ${within}${pricing}, with no cache breaks and no turns lost to failed calls.`;
  } else {
    figure = m.text(waste);
    title = " went to waste";
    body = `That is ${fmtSharePct(waste, work)} of the ${workText} your agents used in ${within}${pricing}.`;
  }
  return {
    agent,
    unit,
    m,
    tools,
    sums,
    causes: wasteCauses(data, agent, sums, unit),
    priced: unpriced < events,
    figure,
    title,
    body,
    signals: signalCells(data, agent, sums, slices, m),
  };
}

/**
 * The headline, the table, where the waste went and the signals under them. Every agent and unit is laid out at once
 * in the same place, so switching between them never resizes the panel: the figures roll and the rest fades across.
 */
function Verdict({
  data,
  agent,
  slices,
  periods,
  onJump,
}: {
  data: UsageData;
  agent: AgentFilter;
  slices: readonly TimeSlice[];
  periods: readonly TimeSlice[];
  onJump: (target: FindingTarget) => void;
}) {
  const { unit } = useMeasure();
  const { within } = RANGE_META[data.range.key];
  const variants = useMemo(() => {
    const agents: AgentFilter[] = ["all", ...data.tools.filter((t) => t.found).map((t) => t.tool)];
    return agents.flatMap((a) => (["tokens", "usd"] as const).map((u) => buildVariant(data, a, u, slices, within)));
  }, [data, slices, within]);
  const active = Math.max(
    0,
    variants.findIndex((v) => v.agent === agent && v.unit === unit)
  );
  const now = variants[active];
  const anyCauses = variants.some((v) => v.causes.length > 0);
  // Which cause is picked on the ring. It starts over when the agent or unit changes.
  const view = `${agent}-${unit}`;
  const [pick, setPick] = useState({ view, at: 0 });
  const at = pick.view === view ? pick.at : 0;
  const setAt = (i: number) => setPick({ view, at: i });

  const titleOf = (v: Variant, live: boolean) =>
    v.figure !== null ? (
      <>
        <span className="text-accent">{live ? <Odometer text={v.figure} className="leading-none" /> : v.figure}</span>
        {v.title}
      </>
    ) : (
      v.title
    );

  return (
    <>
      <Panel aria-label="Verdict" className={cn(anyCauses && "lg:grid-cols-[minmax(0,1fr)_20rem]")}>
        <Cell className="sm:p-6">
          <header>
            <h1 className="grid text-[clamp(2.25rem,5vw,3.75rem)] font-semibold leading-[1] tracking-[-0.05em]">
              {/* Each headline, unseen, holds the space of the longest; the one in view sits on top of them. */}
              {variants.map((v) => (
                <span key={`${v.agent}-${v.unit}`} aria-hidden="true" className="invisible [grid-area:1/1] text-balance">
                  {titleOf(v, false)}
                </span>
              ))}
              <span className="[grid-area:1/1] text-balance">
                {now.figure !== null ? (
                  titleOf(now, true)
                ) : (
                  <span key={now.title} className="inline-block transition-opacity duration-300 starting:opacity-0">
                    {now.title}
                  </span>
                )}
              </span>
            </h1>
            <Stack active={active} className="mt-3">
              {variants.map((v) => (
                <p key={`${v.agent}-${v.unit}`} className="max-w-[62ch] text-[16px] text-pretty text-muted">
                  {v.body}
                </p>
              ))}
            </Stack>
          </header>
          <Stack active={active}>
            {variants.map((v) => (
              <MeasureContext.Provider key={`${v.agent}-${v.unit}`} value={v.m}>
                {v.priced && v.sums.events > 0 && (
                  <section aria-label="Spend and waste over time" className="mt-5">
                    <h2 className="text-[14px] text-muted">Where the {v.unit === "usd" ? "money" : "tokens"} went, over time</h2>
                    <SpendTable slices={periods} tools={v.tools} agent={v.agent} />
                  </section>
                )}
              </MeasureContext.Provider>
            ))}
          </Stack>
        </Cell>
        {anyCauses && <WhereItWent key={data.range.key} variants={variants} active={active} at={at} onSelect={setAt} onJump={onJump} />}
      </Panel>
      {/* The signals are their own panel, so the verdict ends where its table and ring do. */}
      <Panel aria-label="Signals">
        <Signals variants={variants} active={active} onJump={onJump} />
      </Panel>
    </>
  );
}

/** Spend and waste over time, newest first. Every stretch of the range has a row, so each agent shows the same rows; a
 * stretch with no work is a dash. */
function SpendTable({ slices, tools, agent }: { slices: readonly TimeSlice[]; tools: readonly ToolReport[]; agent: AgentFilter }) {
  const m = useMeasure();
  const rows = [...slices].reverse();
  const perTool = tools.length > 1 && "hidden sm:table-cell";
  const top = Math.max(1e-9, ...rows.map((s) => sliceSum(s, agent, m.workField)));
  return (
    <table className="mt-3 w-full text-left text-[14.5px]">
      <thead className="text-[13.5px] text-muted">
        <tr>
          <th scope="col" className="pb-2 font-normal">
            When
          </th>
          {tools.map((t) => (
            <th key={t.tool} scope="col" className={cn("pb-2 pl-4 text-right font-normal", perTool)}>
              {TOOL_META[t.tool].name}
            </th>
          ))}
          {tools.length > 1 && (
            <th scope="col" className="pb-2 pl-4 text-right font-normal">
              Total
            </th>
          )}
          <th scope="col" className="hidden w-[26%] pb-2 pl-6 font-normal md:table-cell">
            <span className="sr-only">Share wasted</span>
          </th>
          <th scope="col" className="pb-2 pl-4 text-right font-normal">
            Wasted
          </th>
        </tr>
      </thead>
      <tbody className="font-mono text-[13.5px]">
        {rows.map((s) => {
          const idle = sliceSum(s, agent, "events") === 0;
          const waste = sliceSum(s, agent, m.wasteField);
          const spent = sliceSum(s, agent, m.workField);
          const cell = (value: number) => (idle ? "–" : m.short(value));
          return (
            <tr key={s.start} className={cn("group border-t border-rule", idle && "text-faint")}>
              <th scope="row" className={cn("py-1.5 font-sans text-[14.5px] font-normal", idle && "text-muted")}>
                {s.title}
              </th>
              {tools.map((t) => {
                const value = s.tools[t.tool]?.[m.workField] ?? 0;
                return (
                  <td key={t.tool} className={cn("py-1.5 pl-4 text-right", tools.length > 1 && (value > 0 ? "text-muted" : "text-faint"), perTool)}>
                    {cell(value)}
                  </td>
                );
              })}
              {tools.length > 1 && <td className="py-1.5 pl-4 text-right">{cell(spent)}</td>}
              <td aria-hidden="true" className="hidden py-1.5 pl-6 align-middle md:table-cell">
                {/* The stretch's spend in blue, with the wasted part of it at the end in coral. */}
                <span className="relative block h-1.5 rounded-full bg-wash">
                  <span
                    className="absolute inset-y-0 left-0 flex justify-end overflow-hidden rounded-full bg-signal/60 transition-colors duration-200 group-hover:bg-signal"
                    style={{ width: `${(100 * spent) / top}%` }}
                  >
                    <span
                      className="h-full bg-accent"
                      style={{
                        width: `${spent > 0 ? (100 * waste) / spent : 0}%`,
                      }}
                    />
                  </span>
                </span>
              </td>
              <td className={cn("py-1.5 pl-4 text-right", waste > 0 ? "text-ink" : "text-faint")}>{cell(waste)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

interface WasteCause {
  key: string;
  label: string;
  count: string;
  /** In the unit shown. */
  amount: number;
  category: DiagCategory;
}

/** What the waste was made of, largest first, in whole cents or tokens that still add up to the headline. */
function wasteCauses(data: UsageData, agent: AgentFilter, sums: WasteFigures, unit: Unit): WasteCause[] {
  const causes: WasteCause[] = breakCauses(data, agent, unit).map((c) => ({
    key: c.key,
    label: c.label,
    count: plural(c.count, ["break", "breaks"]),
    amount: c.amount,
    category: "cache",
  }));
  if (sums.recoveryWaste > 0) {
    causes.push({
      key: "errors",
      label: "Failed calls",
      count: plural(sums.errors, ["failure", "failures"]),
      amount: sums.recoveryWaste,
      category: "friction",
    });
  }
  causes.sort((a, b) => b.amount - a.amount);
  const scale = unit === "usd" ? 100 : 1;
  const whole = causes.map((c) => Math.round(c.amount * scale));
  if (whole.length > 0) whole[0] += Math.round(sums.waste * scale) - whole.reduce((a, c) => a + c, 0);
  return causes.map((c, i) => ({ ...c, amount: whole[i] / scale })).filter((c) => c.amount > 0);
}

const RING_GREYS = ["stroke-ink/70", "stroke-ink/45", "stroke-ink/28", "stroke-ink/18"];

/** The waste by cause on a ring you can turn, with the causes listed under it. Only the picked cause is in coral. */
function WhereItWent({
  variants,
  active,
  at,
  onSelect,
  onJump,
}: {
  variants: readonly Variant[];
  active: number;
  at: number;
  onSelect: (i: number) => void;
  onJump: (target: FindingTarget) => void;
}) {
  const now = variants[active];
  const index = Math.min(at, Math.max(0, now.causes.length - 1));
  const categories = now.causes.map((c, i) => ({
    name: c.label,
    amount: c.amount,
    note: `${c.count}, ${fmtSharePct(c.amount, now.sums.waste)}`,
    stroke: i === index ? "stroke-accent" : RING_GREYS[Math.min(i, RING_GREYS.length - 1)],
    dot: i === index ? "bg-accent" : "bg-ink/45",
  }));
  const picked = now.causes[index];
  return (
    <Cell
      title="Where it went"
      right={
        picked && (
          <TextLink onClick={() => onJump({ page: "diagnostics", category: picked.category, sectionId: "evidence" })}>Evidence</TextLink>
        )
      }
      className="flex flex-col sm:p-6"
    >
      {/* The ring's own box, kept when there is nothing to draw in it. */}
      <div className="grid">
        <div aria-hidden="true" className="mx-auto aspect-square w-full max-w-[12rem] [grid-area:1/1]" />
        {now.causes.length > 0 ? (
          <SpendingRing
            key={`${now.agent}-${now.unit}`}
            label="Waste by cause"
            categories={categories}
            format={now.m.short}
            value={index}
            onSelect={onSelect}
            legend={false}
            ringClassName="max-w-[12rem]"
            className="[grid-area:1/1] transition-opacity duration-300 starting:opacity-0"
          />
        ) : (
          <p key={`${now.agent}-${now.unit}`} className="self-center text-center text-[14px] text-muted [grid-area:1/1] transition-opacity duration-300 starting:opacity-0">
            Nothing went to waste.
          </p>
        )}
      </div>
      <Stack active={active} className="mt-3 flex-1" layerClassName="flex flex-col">
        {variants.map((v) => (
          <CauseList key={`${v.agent}-${v.unit}`} variant={v} at={v === now ? index : 0} onSelect={onSelect} />
        ))}
      </Stack>
    </Cell>
  );
}

function CauseList({ variant, at, onSelect }: { variant: Variant; at: number; onSelect: (i: number) => void }) {
  const { causes, m } = variant;
  if (causes.length === 0) return null;
  return (
    <>
      <ul aria-label="Waste by cause" className="border-b border-rule">
        {causes.map((c, i) => (
          <li key={c.key} className="border-t border-rule">
            <button
              type="button"
              aria-pressed={i === at}
              onClick={() => onSelect(i)}
              className={cn("flex w-full cursor-pointer items-center gap-3 py-1 text-left leading-tight transition-colors duration-150", i === at ? "text-ink" : "text-muted hover:text-ink")}
            >
              <span aria-hidden="true" className={cn("h-4 shrink-0 rounded-[1px] transition-[width] duration-200", i === at ? "w-2.5 bg-accent" : "w-[3px] bg-ink/45")} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14.5px]">{c.label}</span>
                <span className="mt-0.5 block text-[13px] text-muted">{c.count}</span>
              </span>
              <span className="font-mono text-[13.5px]">{m.short(c.amount)}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

// ---- signals -------------------------------------------------------------------------------------------------------

interface SignalCell {
  key: DiagCategory;
  label: string;
  value: string;
  note: string;
  noteAlert?: boolean;
  viz: ReactNode;
}

function signalCells(data: UsageData, agent: AgentFilter, sums: WasteFigures, slices: readonly TimeSlice[], m: Measure): SignalCell[] {
  const ins = data.insights;
  const payload = activePayloadStats(ins.payloadBloat, agent);
  const tax = matchesAgent("claude", agent) ? ins.schemaTax.claude : null;
  const idle = tax?.lowUseServers ?? [];
  const idleTokens = idle.reduce((a, s) => a + s.schemaTokensPerTurn, 0);
  const waits = ins.waitTime.byTool.filter((w) => matchesAgent(w.tool, agent));
  const wait = (pick: (w: (typeof waits)[number]) => number) => waits.reduce((a, w) => a + pick(w), 0);
  const waited = wait((w) => w.totalMs);

  return [
    {
      key: "cache",
      label: "Cache breaks",
      value: int(sums.breaks),
      note: sums.breakWaste > 0 ? `${m.text(sums.breakWaste)} wasted` : "None paid for",
      noteAlert: sums.breakWaste > 0,
      viz: <MicroBars values={slices.map((s) => sliceSum(s, agent, "breaks"))} />,
    },
    {
      key: "friction",
      label: "Failed calls",
      value: int(sums.errors),
      note: sums.recoveryWaste > 0 ? `${m.text(sums.recoveryWaste)} wasted` : "None paid for",
      noteAlert: sums.recoveryWaste > 0,
      viz: <MicroBars values={slices.map((s) => sliceSum(s, agent, "errorTurns"))} />,
    },
    {
      key: "schema",
      label: "Tools never called",
      value: tax ? int(tax.avgUnusedTools) : "–",
      note: tax ? (idleTokens > 0 ? `${compact(idleTokens)} idle tokens a turn` : `of ${int(tax.avgDeclaredTools)} loaded`) : "Only Claude Code logs this",
      viz: tax ? <DotCount total={tax.avgDeclaredTools} filled={Math.max(0, tax.avgDeclaredTools - tax.avgUnusedTools)} /> : <MicroSplit parts={[{ value: 1, tone: "bg-tick" }]} />,
    },
    {
      key: "payloads",
      label: "Oversized outputs",
      value: int(payload.jumboCount),
      note: payload.amplifiedTokens > 0 ? `${compact(payload.amplifiedTokens)} tokens sent again` : "None over 16 KB",
      viz: (
        <MicroSplit
          parts={[
            { value: payload.jumboBytes, tone: "bg-ink/80" },
            {
              value: Math.max(0, payload.totalBytes - payload.jumboBytes),
              tone: "bg-tick",
            },
            { value: payload.totalBytes > 0 ? 0 : 1, tone: "bg-tick" },
          ]}
        />
      ),
    },
    {
      key: "wait",
      label: "Spent waiting",
      value: fmtDuration(waited),
      note: waited > 0 ? `${fmtDuration(wait((w) => w.thinkingMs))} on the model` : "No timings logged",
      viz: (
        <MicroSplit
          parts={[
            { value: wait((w) => w.thinkingMs), tone: "bg-ink/80" },
            { value: wait((w) => w.toolExecMs), tone: "bg-ink/40" },
            { value: wait((w) => w.toolStreamMs), tone: "bg-tick" },
            { value: waited > 0 ? 0 : 1, tone: "bg-tick" },
          ]}
        />
      ),
    },
  ];
}

/** The five signals under the verdict. The figures roll from one agent to the next; the notes and sketches fade. */
function Signals({ variants, active, onJump }: { variants: readonly Variant[]; active: number; onJump: (target: FindingTarget) => void }) {
  const cells = variants[active].signals;
  return (
    <ul className="grid grid-cols-2 gap-px sm:grid-cols-3 lg:grid-cols-5">
      {cells.map((c, i) => {
        const Icon = CATEGORY_ICON[c.key];
        return (
          <li key={c.key} className={cn("min-w-0 bg-card", i === 0 && "max-sm:col-span-2", i > 2 && "sm:max-lg:last:col-span-2")}>
            <button
              type="button"
              onPointerMove={trackLight}
              onClick={() =>
                onJump({
                  page: "diagnostics",
                  category: c.key,
                  sectionId: "evidence",
                })
              }
              className="ic-light group flex h-full w-full cursor-pointer flex-col px-5 py-4 text-left -outline-offset-2"
            >
              <span className="flex items-center gap-2 text-[14px] text-muted">
                <Icon aria-hidden="true" className="size-4 shrink-0" />
                <span className="min-w-0 truncate">{c.label}</span>
                <ArrowRight
                  aria-hidden="true"
                  className="ml-auto size-3.5 shrink-0 opacity-0 max-sm:hidden transition-[opacity,translate] duration-200 group-hover:translate-x-0.5 group-hover:opacity-100 group-focus-visible:opacity-100"
                />
              </span>
              <span className="mt-2 block text-[30px] font-semibold leading-none tracking-[-0.045em]">
                <Odometer text={c.value} />
              </span>
              <Stack as="span" active={active} className="mt-2">
                {variants.map((v) => {
                  const cell = v.signals[i];
                  return (
                    <span key={`${v.agent}-${v.unit}`} className="flex items-center gap-1.5 text-[13.5px] leading-snug text-muted">
                      {cell.noteAlert && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-accent" />}
                      {cell.note}
                    </span>
                  );
                })}
              </Stack>
              <Stack as="span" active={active} className="mt-auto pt-3">
                {variants.map((v) => (
                  <span key={`${v.agent}-${v.unit}`} className="block">
                    {v.signals[i].viz}
                  </span>
                ))}
              </Stack>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ---- findings ------------------------------------------------------------------------------------------------------

function Findings({
  findings,
  plan,
  openId,
  onOpen,
  onJump,
}: {
  findings: readonly ShownFinding[];
  plan: readonly ActionFix[];
  openId: string | null;
  onOpen: (id: string | null) => void;
  onJump: (target: FindingTarget) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? findings : findings.slice(0, TOP_FINDINGS);
  const index = findings.findIndex((f) => f.id === openId);
  const open = findings[index];
  // One short list to start with. The full set is long enough to need its headings.
  const groups = all
    ? KIND_ORDER.map((kind) => ({
        kind,
        items: shown.filter((f) => findingKind(f) === kind),
      })).filter((g) => g.items.length > 0)
    : [{ kind: "waste" as const, items: shown }];

  return (
    <Cell
      title="What we found"
      note="Ranked by what it costs you."
      right={
        findings.length > TOP_FINDINGS && (
          <button type="button" onClick={() => setAll((v) => !v)} className="btn-quiet h-9 px-3.5 text-[14px]">
            {all ? `Top ${TOP_FINDINGS}` : `All ${findings.length}`}
          </button>
        )
      }
    >
      <div className={cn("space-y-7", all && "max-h-[33rem] overflow-y-auto overscroll-contain")}>
        {groups.map((g) => (
          <div key={g.kind}>
            {all && <h3 className="mb-2 text-[14px] text-muted">{KIND_LABEL[g.kind]}</h3>}
            <ul>
              {g.items.map((f) => (
                <li key={f.id} className="border-t border-rule">
                  <button
                    type="button"
                    onClick={() => onOpen(f.id)}
                    className="group flex w-full cursor-pointer items-center gap-4 py-3.5 text-left -outline-offset-2 transition-colors hover:bg-wash"
                  >
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-wash transition-transform duration-200 ease-(--ease) group-hover:translate-x-2">
                      <AgentMark tool={f.tool} className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1 transition-transform duration-200 ease-(--ease) group-hover:translate-x-2">
                      <span className="block text-[15.5px] font-medium leading-snug tracking-[-0.015em] text-pretty wrap-anywhere">{findingTitle(f)}</span>
                      <span className="block text-[13.5px] text-muted sm:truncate">
                        {TOOL_META[f.tool].name}. {sentence(findingNote(f))}
                      </span>
                    </span>
                    <span
                      className={cn(
                        "shrink-0 text-[19px] font-semibold tracking-[-0.03em] tabular-nums transition-transform duration-200 ease-(--ease) group-hover:-translate-x-2",
                        findingKind(f) === "waste" && "text-accent-text"
                      )}
                    >
                      {f.figure}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <Drawer
        open={Boolean(open)}
        onClose={() => onOpen(null)}
        label="Finding"
        step={{
          index,
          count: findings.length,
          onStep: (i) => onOpen(findings[i]?.id ?? null),
        }}
      >
        {open && <FindingDetail finding={open} fix={fixForFinding(open.id, plan)} onJump={onJump} />}
      </Drawer>
    </Cell>
  );
}

function FindingDetail({ finding, fix, onJump }: { finding: Finding; fix: ActionFix | null; onJump: (target: FindingTarget) => void }) {
  const target = targetForFinding(finding.id);
  return (
    <>
      <DrawerTitle
        eyebrow={TOOL_META[finding.tool].name}
        title={findingTitle(finding)}
        figure={finding.figure}
        figureNote={findingNote(finding)}
        alert={findingKind(finding) === "waste"}
      />
      <p className="mt-6 leading-relaxed text-pretty text-muted">{finding.summary}</p>
      {(finding.action || fix || finding.command) && (
        <DrawerPart title="What to do">
          {finding.action && <p className="leading-relaxed text-pretty">{finding.action}</p>}
          {fix ? (
            <div className="mt-5">
              <Snippet title={fix.snippetTitle} text={fix.snippet} copyLabel={fix.copyLabel} />
            </div>
          ) : (
            finding.command && (
              <div className="mt-5">
                <Snippet title={`In ${TOOL_META[finding.tool].name}`} text={finding.command} />
              </div>
            )
          )}
        </DrawerPart>
      )}
      {finding.evidence.length > 0 && (
        <DrawerPart title="Evidence">
          <Facts rows={finding.evidence} />
        </DrawerPart>
      )}
      {target && (
        <div className="mt-8">
          <TextLink onClick={() => onJump(target)}>
            {target.page === "diagnostics" ? "See it in Diagnostics" : target.page === "work" ? "See it in Sessions & Work" : "See it under your agents"}
          </TextLink>
        </div>
      )}
    </>
  );
}

// ---- agents --------------------------------------------------------------------------------------------------------

function Agents({
  data,
  tools,
  slices,
  agent,
  onAgentChange,
}: {
  data: UsageData;
  tools: readonly ToolReport[];
  slices: readonly TimeSlice[];
  agent: AgentFilter;
  onAgentChange: (next: AgentFilter) => void;
}) {
  const m = useMeasure();
  const several = data.tools.filter((t) => t.found).length > 1;
  // In dollars the token count stays beside the price, to show what one costs; in tokens it would repeat Work.
  const cols = m.unit === "usd" ? "md:grid-cols-[minmax(0,1.5fr)_minmax(0,2fr)_repeat(5,minmax(0,1fr))]" : "md:grid-cols-[minmax(0,1.5fr)_minmax(0,2fr)_repeat(4,minmax(0,1fr))]";
  return (
    <Cell
      title={tools.length > 1 ? "Your agents" : "Your agent"}
      right={
        agent !== "all" &&
        several && (
          <button type="button" onClick={() => onAgentChange("all")} className="btn-quiet h-9 px-3.5 text-[14px]">
            Show all agents
          </button>
        )
      }
      className="lg:col-span-full"
    >
      <div className={cn("hidden gap-x-5 pb-2 text-right text-[13.5px] text-muted md:grid", cols)}>
        <span className="text-left">Agent</span>
        <span className="text-left">{m.unit === "usd" ? "Spend over time" : "Tokens over time"}</span>
        <span>Sessions</span>
        {m.unit === "usd" && <span>Tokens</span>}
        <span>Cache hits</span>
        <span>Work</span>
        <span>Wasted</span>
      </div>
      <ul>
        {tools.map((t) => {
          const { totals } = t;
          const cache = data.insights.cacheHealth.find((c) => c.tool === t.tool);
          const waste = slices.reduce((a, s) => a + (s.tools[t.tool]?.[m.wasteField] ?? 0), 0);
          const unpriced = m.unit === "usd" && totals.events > 0 && totals.unpricedEvents === totals.events;
          const tokens = workTokens(t);
          const row = (
            <>
              <span className="flex min-w-0 items-center gap-3">
                <AgentMark tool={t.tool} className="size-5" />
                <span className="min-w-0">
                  <span className="block truncate text-[15.5px] font-medium tracking-[-0.015em]">{TOOL_META[t.tool].name}</span>
                  <span className="block truncate text-[13.5px] text-muted">
                    {t.plan
                      ? `${t.plan.source === "set" ? "Plan" : t.plan.name}${t.plan.monthlyUsd !== null ? `, ${price(t.plan.monthlyUsd)} a month` : ""}`
                      : plural(totals.events, ["turn", "turns"])}
                  </span>
                </span>
              </span>
              <MicroBars
                values={slices.map((s) => s.tools[t.tool]?.[m.workField] ?? 0)}
                marked={slices.map((s) => s.tools[t.tool]?.[m.wasteField] ?? 0)}
                className="h-9 max-md:order-last max-md:col-span-full"
              />
              <span className="hidden text-right font-mono text-[13.5px] md:block">{int(totals.sessions)}</span>
              {m.unit === "usd" && <span className="hidden text-right font-mono text-[13.5px] md:block">{compact(tokens)}</span>}
              <span className="hidden text-right font-mono text-[13.5px] md:block">{cache && cache.totalReadTokens > 0 ? `${Math.round(cache.hitRate * 100)}%` : "–"}</span>
              <span className="text-right font-mono text-[13.5px] max-md:self-center">{unpriced ? "–" : m.short(m.pick(totals.valueUsd, tokens))}</span>
              <span className={cn("hidden text-right font-mono text-[13.5px] md:block", waste > 0 ? "text-accent-text" : "text-faint")}>{unpriced ? "–" : m.short(waste)}</span>
            </>
          );
          const cls = cn("grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-3 border-t border-rule py-4 text-left", cols);
          return (
            <li key={t.tool}>
              {agent === "all" && several ? (
                <button
                  type="button"
                  aria-label={`Show only ${TOOL_META[t.tool].name}`}
                  onClick={() => onAgentChange(t.tool)}
                  className={cn(cls, "cursor-pointer -outline-offset-2 transition-colors hover:bg-wash")}
                >
                  {row}
                </button>
              ) : (
                <div className={cls}>{row}</div>
              )}
            </li>
          );
        })}
      </ul>
    </Cell>
  );
}

function CacheHealth({ data, tools, slices, agent }: { data: UsageData; tools: readonly ToolReport[]; slices: readonly TimeSlice[]; agent: AgentFilter }) {
  const m = useMeasure();
  const rows = useMemo<UptimeRow[]>(() => {
    const mostBreaks = Math.max(1, ...slices.flatMap((s) => tools.map((t) => s.tools[t.tool]?.breaks ?? 0)));
    return tools.map((t) => {
      const cache = data.insights.cacheHealth.find((c) => c.tool === t.tool);
      return {
        name: TOOL_META[t.tool].name,
        icon: <AgentMark tool={t.tool} className="size-4" />,
        value: cache && cache.totalReadTokens > 0 ? `${(cache.hitRate * 100).toFixed(1)}%` : "No cached turns",
        cells: slices.map((s) => {
          const slice = s.tools[t.tool];
          if (!slice || slice.promptTokens === 0) return { level: null };
          return {
            level: slice.cachedTokens / slice.promptTokens,
            marked: (0.6 * slice.breaks) / mostBreaks,
          };
        }),
      };
    });
  }, [data.insights.cacheHealth, tools, slices]);
  const describe = (i: number | null) => {
    if (i === null) return "Taller bars had more served from cache. Coral marks the breaks.";
    const s = slices[i];
    if (sliceSum(s, agent, "events") === 0) return `${s.title}: no work`;
    const prompt = sliceSum(s, agent, "promptTokens");
    const breaks = sliceSum(s, agent, "breaks");
    return (
      <>
        {s.title}: <span className="text-ink">{prompt > 0 ? `${Math.round((100 * sliceSum(s, agent, "cachedTokens")) / prompt)}% from cache` : "nothing cached"}</span>
        {breaks > 0 && <span className="text-accent-text">, {plural(breaks, ["break", "breaks"])}</span>}
      </>
    );
  };
  return (
    <Cell title="Cache health">
      <UptimeCard
        label="Prompt cache hit rate by agent over time"
        rows={rows}
        describe={describe}
        startLabel={shortDay(slices[0]?.start ?? data.range.from)}
        endLabel="Now"
        renderDetail={(i) => (
          <>
            <p className="text-[15px] font-medium">{slices[i].title}</p>
            <div className="mt-3">
              <Facts
                rows={[
                  {
                    label: "Turns",
                    value: int(sliceSum(slices[i], agent, "events")),
                  },
                  {
                    label: "Work",
                    value: m.text(sliceSum(slices[i], agent, m.workField)),
                  },
                  {
                    label: "Cache breaks",
                    value: int(sliceSum(slices[i], agent, "breaks")),
                  },
                  {
                    label: "Turns after a failed call",
                    value: int(sliceSum(slices[i], agent, "errorTurns")),
                  },
                  {
                    label: "Wasted",
                    value: m.text(sliceSum(slices[i], agent, m.wasteField)),
                  },
                ]}
              />
            </div>
          </>
        )}
      />
    </Cell>
  );
}

/** Where each plan window stands. Codex reports a percent; Claude Code's is measured against its own largest window. */
function Quota({ data, tools, within }: { data: UsageData; tools: readonly ToolReport[]; within: string }) {
  const gauges = tools.flatMap((t) => t.windows.map((w) => ({ tool: t.tool, win: w })));
  const claude = tools.some((t) => t.tool === "claude") && data.insights.windows.length > 0;
  return (
    <Cell title="Plan windows" note={gauges.length > 0 ? "The fill is what you have used. The long tick is time gone by." : undefined}>
      {gauges.length === 0 && !claude ? (
        <p className="text-muted">No plan limits in these logs.</p>
      ) : (
        <div className={cn("grid gap-6", gauges.length === 1 && claude && "sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]")}>
          {gauges.length > 0 && (
            <div className="flex gap-3">
              {gauges.map(({ tool, win }) => (
                <WindowGauge key={`${tool}-${win.label}`} name={gauges.length > 1 ? `${TOOL_META[tool].name}, ${win.label.toLowerCase()}` : win.label} win={win} />
              ))}
            </div>
          )}
          {claude && (
            <div className="min-w-0">
              <WindowBars windows={data.insights.windows} within={within} asOf={data.generatedAt} />
            </div>
          )}
        </div>
      )}
    </Cell>
  );
}

function WindowGauge({ name, win }: { name: string; win: WindowStatus }) {
  const m = useMeasure();
  const resets = win.resetsAt ? `Resets ${when(win.resetsAt)}` : undefined;
  const shape = "flex-1 rounded-[18px] bg-wash";
  if (!win.open) {
    return (
      <LiquidGauge
        readOnly
        value={0}
        label={name}
        detail={win.kind === "estimated" ? "Closed" : "Reset"}
        status={win.kind === "estimated" ? "Opens with your next message" : `Last read ${when(win.asOf)}`}
        className={shape}
      />
    );
  }
  if (win.kind === "estimated") {
    const now = m.pick(win.valueUsd, win.tokens);
    const peak = Math.max(m.pick(win.peakValueUsd ?? 0, win.peakTokens ?? 0), now);
    return (
      <LiquidGauge
        readOnly
        value={peak > 0 ? (100 * now) / peak : 0}
        label={name}
        detail={peak > 0 ? `of your record, ${m.text(peak)}` : "First window on record"}
        status={resets}
        mark={win.elapsedPercent}
        className={shape}
      />
    );
  }
  const used = win.usedPercent ?? 0;
  const pace =
    win.limitAt !== null && used < 100
      ? `Runs out ${when(win.limitAt)}`
      : win.projectedPercent !== null
        ? `On pace for ${Math.round(Math.min(100, win.projectedPercent))}%`
        : undefined;
  return <LiquidGauge readOnly value={used} label={name} detail={pace} status={resets} mark={win.elapsedPercent} warnAt={win.limitAt !== null ? 0 : 90} className={shape} />;
}

// ---- nothing installed ---------------------------------------------------------------------------------------------

export function NoLogs({ data }: { data: UsageData }) {
  const dirs = data.tools.flatMap((t) => t.dirs);
  return (
    <div className="space-y-16">
      <Hero
        lead="No agent logs"
        rest="on this machine yet."
        body="Run a session in Claude Code, Codex or Antigravity. It writes its own log, and this page reads it within ten seconds."
        aside={<CopyButton variant="primary" text="npx @inferencache/cache usage" label="Copy CLI command" />}
      />
      {dirs.length > 0 ? (
        <div className="max-w-xl">
          <p className="mb-3 text-muted">Looked in</p>
          <ul className="border-b border-rule">
            {dirs.map((d) => (
              <li key={d} className="border-t border-rule py-3 font-mono text-[13.5px]">
                {d}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <Note>Looked in the default log folders.</Note>
      )}
    </div>
  );
}

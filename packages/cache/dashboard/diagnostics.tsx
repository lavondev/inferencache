import { type ReactNode, useMemo, useState } from "react";
import SmoothTab from "@/components/kokonutui/smooth-tab";
import SpendingRing from "@/components/kokonutui/spending-ring";
import UptimeCard, { type UptimeRow } from "@/components/kokonutui/uptime-card";
import { cn } from "@/lib/utils";
import type { Tool, UsageData } from "../src/usage";
import type { CacheBreakCause } from "../src/usage-insights";
import { FixDrawer, RulesDrawer } from "./fixes";
import {
  type ActionFix,
  activePayloadStats,
  type AgentFilter,
  baseName,
  breakCauses,
  buildActionPlan,
  combinedPatchText,
  compact,
  type DiagCategory,
  ERR_CAT,
  type FindingTarget,
  fmtBytes,
  fmtDuration,
  int,
  matchesAgent,
  modelLabel,
  numberWord,
  pct,
  plural,
  RANGE_META,
  serverLabel,
  sharedWaste,
  shortDay,
  shortProject,
  timeSlices,
  TOOL_META,
  when,
  type Measure,
} from "./model";
import { type BarRow, BarRows, Choice, CopyButton, PageHead } from "./ui";
import { useMeasure } from "./unit";
import { AgentMark, CATEGORY_ICON, Cell, DotCount, FILLS, Layer, Panel, trackLight } from "./visuals";

interface DiagnosticsProps {
  data: UsageData;
  agent: AgentFilter;
  category: DiagCategory;
  onCategoryChange: (next: DiagCategory) => void;
  onJump: (target: FindingTarget) => void;
}

interface BenchProps {
  data: UsageData;
  agent: AgentFilter;
  meas: Measure;
}

interface DialPart {
  label: string;
  value: number;
  note: string;
  /** Waste is coral. Everything else is a shade of ink. */
  tone: "accent" | "ink";
}

interface Exhibit {
  title: string;
  note?: string;
  right?: ReactNode;
  body: ReactNode;
}

/** One kind of problem: its row in the list, its dial, and what the logs show. */
interface Case {
  id: DiagCategory;
  name: string;
  figure: string;
  alert: boolean;
  /** Reads after the figure in the list, such as "from 104 breaks". */
  note: string;
  title: string;
  body: string;
  dialLabel: string;
  parts: DialPart[];
  format: (v: number) => string;
  facts: { label: string; value: string }[];
}

/** What came before a cache break, as the start of a sentence. */
const before = (cause: CacheBreakCause, gapMs: number): string =>
  cause === "idle_ttl"
    ? `After a ${fmtDuration(gapMs)} pause`
    : cause === "shape_change"
      ? "After a prompt or tool change"
      : "With no long pause";

const STROKES = {
  accent: ["stroke-accent", "stroke-accent/72", "stroke-accent/50", "stroke-accent/34", "stroke-accent/24", "stroke-accent/18"],
  ink: ["stroke-ink/90", "stroke-ink/65", "stroke-ink/46", "stroke-ink/32", "stroke-ink/22", "stroke-ink/16"],
};

/** Each part's place among the parts of its own tone, so shades step down without gaps. */
const shadeOf = (parts: readonly DialPart[], i: number) =>
  Math.min(5, parts.slice(0, i).filter((p) => p.tone === parts[i].tone).length);

/** The largest few, and one part for the rest of `total`. */
function topParts(parts: DialPart[], total: number, rest: (value: number) => DialPart, keep = 5): DialPart[] {
  const top = [...parts].sort((a, b) => b.value - a.value).slice(0, keep).filter((p) => p.value > 0);
  const left = total - top.reduce((a, p) => a + p.value, 0);
  return left > total * 0.005 ? [...top, rest(left)] : top;
}

function buildCases({ data, agent, meas }: BenchProps): Case[] {
  const ins = data.insights;
  const { within } = RANGE_META[data.range.key];
  const several = agent === "all";
  const who = (tool: Tool, text: string) => (several ? `${TOOL_META[tool].name}, ${text}` : text);

  // Cache breaks
  const forensics = ins.cacheForensics.filter((c) => matchesAgent(c.tool, agent));
  const breaks = forensics.reduce((a, c) => a + c.breaks, 0);
  const breakWaste = forensics.reduce((a, c) => a + meas.pick(c.extraUsd, c.extraTokens), 0);
  const worstOf = (w: { extraUsd: number; lostTokens: number }) => meas.pick(w.extraUsd, w.lostTokens);
  const worst = forensics.flatMap((c) => (c.worstBreak ? [c.worstBreak] : [])).sort((a, b) => worstOf(b) - worstOf(a))[0];
  const inTokens = meas.unit === "tokens";

  // Failed calls
  const errs = ins.errorClusters.byTool.filter((e) => matchesAgent(e.tool, agent));
  const clusters = ins.errorClusters.clusters.filter((c) => matchesAgent(c.tool, agent));
  const esum = (pick: (e: (typeof errs)[number]) => number) => errs.reduce((a, e) => a + pick(e), 0);
  const recovery = esum((e) => meas.pick(e.recoveryUsd, e.recoveryTokens));
  const errors = esum((e) => e.totalErrors);
  const shared = sharedWaste(data, agent, meas.unit);
  const priced = recovery > 0;

  // First turn
  const tax = matchesAgent("claude", agent) ? ins.schemaTax.claude : null;
  const ag = matchesAgent("antigravity", agent) ? ins.schemaTax.antigravity : null;
  const turn1 = tax?.medianTurn1ContextTokens ?? ag?.medianTurn1ContextTokens ?? 0;
  const idleTokens = tax?.lowUseServers.reduce((a, s) => a + s.schemaTokensPerTurn, 0) ?? 0;
  const turnParts: DialPart[] = [];
  if (tax) {
    const total = Math.max(tax.medianTurn1ContextTokens, tax.avgSystemTokensPerTurn + tax.avgSchemaTokensPerTurn);
    const mcp = Math.min(tax.avgSchemaTokensPerTurn, tax.mcpServers.reduce((a, s) => a + s.schemaTokensPerTurn, 0));
    const idle = Math.min(mcp, idleTokens);
    turnParts.push(
      { label: "MCP servers you barely use", value: idle, note: plural(tax.lowUseServers.length, ["server", "servers"]), tone: "accent" },
      { label: "Your first message and files", value: total - tax.avgSystemTokensPerTurn - tax.avgSchemaTokensPerTurn, note: "What you asked for", tone: "ink" },
      { label: "Built-in tools", value: tax.avgSchemaTokensPerTurn - mcp, note: "Come with Claude Code", tone: "ink" },
      { label: "System prompt, CLAUDE.md", value: tax.avgSystemTokensPerTurn, note: "Sent every turn", tone: "ink" },
      { label: "MCP servers in use", value: mcp - idle, note: "Earning their place", tone: "ink" }
    );
  } else if (ag) {
    turnParts.push({ label: "Prompt, tools and message", value: ag.medianTurn1ContextTokens, note: "Antigravity logs one total", tone: "ink" });
  }

  // Payloads
  const load = activePayloadStats(ins.payloadBloat, agent);
  const loadTools = ins.payloadBloat.byTool.filter((t) => matchesAgent(t.tool, agent));

  // Waiting
  const waits = ins.waitTime.byTool.filter((w) => matchesAgent(w.tool, agent));
  const wait = (pick: (w: (typeof waits)[number]) => number) => waits.reduce((a, w) => a + pick(w), 0);
  const routing = ins.subagentRouting.byTool.filter((r) => matchesAgent(r.tool, agent) && r.mainEvents + r.subagentEvents > 0);

  return [
    {
      id: "cache",
      name: "Cache breaks",
      figure: meas.short(breakWaste),
      alert: breakWaste > 0,
      note: inTokens ? `tokens over ${plural(breaks, ["break", "breaks"])}` : plural(breaks, ["break", "breaks"]),
      title: breaks > 0 ? "Paused, then paid again" : "The cache held",
      body:
        breaks > 0
          ? "Pause for too long, or change the prompt or tools, and the next turn sends the whole conversation at full price."
          : `Every warm session kept its cache in ${within}.`,
      dialLabel: inTokens ? "Tokens re-sent after cache breaks, by cause" : "Cost of cache breaks by cause",
      format: meas.short,
      parts: breakCauses(data, agent, meas.unit).map((c) => ({ label: c.label, value: c.amount, note: plural(c.count, ["break", "breaks"]), tone: "accent" })),
      facts: worst
        ? [
            { label: "Worst single break", value: meas.text(worstOf(worst)) },
            { label: "Where", value: shortProject(worst.project) },
            { label: "What came before", value: before(worst.cause, worst.gapMs) },
          ]
        : [],
    },
    {
      id: "friction",
      name: "Failed calls",
      figure: meas.short(Math.max(0, recovery - shared)),
      alert: recovery > shared,
      note: inTokens ? `tokens over ${plural(errors, ["failure", "failures"])}` : plural(errors, ["failure", "failures"]),
      title: errors > 0 ? "Each failure buys another turn" : "Nothing failed",
      body:
        errors > 0
          ? "The turn after a failed call carries the whole conversation with it, so retrying blindly is the dear way to find out."
          : `No tool call failed in ${within}.`,
      dialLabel: priced ? (inTokens ? "Tokens on failed calls, by tool" : "Cost of failed calls by tool") : "Failed calls by tool",
      format: priced ? meas.short : int,
      parts: topParts(
        clusters.map((c) => ({
          label: c.name,
          value: priced ? meas.pick(c.recoveryUsd, c.recoveryTokens) : c.errors,
          note: who(c.tool, plural(c.errors, ["failure", "failures"])),
          tone: "accent" as const,
        })),
        priced ? recovery : errors,
        (value) => ({ label: "Everything else", value, note: "Tools that failed fewer than 5 times", tone: "accent" })
      ),
      facts:
        errors > 0
          ? [
              { label: "Turns spent recovering", value: int(esum((e) => e.recoveryTurns)) },
              { label: "Retry loops", value: int(esum((e) => e.retryStreaks)) },
              // The dial shows what each tool cost in full. This much of it is already in the cache breaks figure.
              ...(shared > 0 ? [{ label: "Counted as cache breaks", value: `${meas.short(shared)} of ${meas.text(recovery)}` }] : []),
            ]
          : [],
    },
    {
      id: "schema",
      name: "First turn",
      figure: turn1 > 0 ? compact(turn1) : "–",
      alert: false,
      note: turn1 > 0 ? "tokens before any work" : "not logged",
      title: turn1 > 0 ? "What loads before you start" : "No first-turn records",
      body:
        turn1 > 0
          ? `Typical for ${tax ? "Claude Code" : "Antigravity"}, and sent again with every turn after it.`
          : agent === "codex"
            ? "Codex does not log its tool list."
            : "Claude Code and Antigravity log what loads on the first turn. Neither has a session in this range.",
      dialLabel: "Tokens on the first turn",
      format: compact,
      parts: turnParts.map((p) => ({ ...p, value: Math.round(Math.max(0, p.value)) })).filter((p) => p.value > 0),
      facts: tax
        ? [
            { label: "Of a 200k window", value: pct(turn1, 200_000) },
            { label: "Files attached", value: `${int(tax.attachmentCount)}, ${fmtBytes(tax.attachmentBytes)}` },
            { label: "Sessions read", value: int(tax.sessionsWithShape) },
          ]
        : [],
    },
    {
      id: "payloads",
      name: "Payloads",
      figure: compact(load.amplifiedTokens),
      alert: false,
      note: "tokens sent again",
      title: load.jumboCount > 0 ? "Big results keep coming back" : "Tool output stayed small",
      body: `A tool result over 16 KB stays in the conversation and goes out with every later turn. There were ${int(load.jumboCount)} of them.`,
      dialLabel: "Tool output by tool",
      format: fmtBytes,
      parts: topParts(
        loadTools.map((t) => ({
          label: t.toolName,
          value: t.totalBytes,
          note: t.jumboCount > 0 ? `${int(t.jumboCount)} oversized` : plural(t.calls, ["call", "calls"]),
          tone: "ink" as const,
        })),
        load.totalBytes,
        (value) => ({ label: "Everything else", value, note: "Smaller tools", tone: "ink" })
      ),
      facts: [
        { label: "Oversized share", value: `${fmtBytes(load.jumboBytes)} of ${fmtBytes(load.totalBytes)}` },
        { label: "Whole-file reads", value: load.fileReads.total > 0 ? `${Math.round(load.fileReads.wholeFileShare * 100)}%` : "None" },
        { label: "Images attached", value: int(load.mediaAttachments) },
      ],
    },
    {
      id: "wait",
      name: "Waiting",
      figure: fmtDuration(wait((w) => w.totalMs)),
      alert: false,
      note: "watching agents work",
      title: "Where your time goes",
      body: "From your message to the end of the turn. Gaps of more than five minutes are left out.",
      dialLabel: "Time spent waiting",
      format: fmtDuration,
      parts: (
        [
          { label: "The model thinking", value: wait((w) => w.thinkingMs), note: "Before it answers", tone: "ink" },
          { label: "Tools running", value: wait((w) => w.toolExecMs), note: "Tests, builds, searches", tone: "ink" },
          { label: "Writing tool calls", value: wait((w) => w.toolStreamMs), note: "Streaming arguments", tone: "ink" },
        ] satisfies DialPart[]
      ).filter((p) => p.value > 0),
      facts: routing.slice(0, 3).map((r) => ({
        label: `${TOOL_META[r.tool].name} on its top model`,
        value: `${Math.round(r.mainFlagshipShare * 100)}% of spend`,
      })),
    },
  ];
}

export function DiagnosticsView({ data, agent, category, onCategoryChange, onJump }: DiagnosticsProps) {
  const meas = useMeasure();
  const plan = useMemo(() => buildActionPlan(data, agent, meas.unit), [data, agent, meas.unit]);
  // Kinds of problem in the order their fixes rank. The ones with nothing to fix come last.
  const cases = useMemo(() => {
    const rank = (id: DiagCategory) => {
      const i = plan.findIndex((f) => f.category === id);
      return i === -1 ? plan.length : i;
    };
    return buildCases({ data, agent, meas }).sort((a, b) => rank(a.id) - rank(b.id));
  }, [data, agent, plan, meas]);
  const [fixId, setFixId] = useState<string | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);

  const rules = plan.filter((f) => f.ruleSection !== null);
  const { within } = RANGE_META[data.range.key];
  const open = cases.find((c) => c.id === category) ?? cases[0];
  const exhibits = buildExhibits(open.id, { data, agent, meas });
  const view = `${open.id}-${agent}-${data.range.key}-${meas.unit}`;
  // Which part of the dial is picked. It starts over on each case.
  const [pick, setPick] = useState({ view, at: 0 });
  const at = pick.view === view ? pick.at : 0;
  const setAt = (i: number) => setPick({ view, at: i });

  return (
    <div>
      <PageHead
        title={plan.length > 0 ? `${numberWord(plan.length)} ${plan.length === 1 ? "fix" : "fixes"}, ranked by impact` : "Nothing to fix"}
        body={
          plan.length > 0
            ? `Worked out from your own sessions in ${within}. Put the rules in AGENTS.md and your agents stop repeating the same mistakes.`
            : `No cache breaks, idle tools or retry loops worth acting on in ${within}. The raw evidence is below.`
        }
        aside={
          rules.length > 0 && (
            <>
              <CopyButton variant="primary" text={combinedPatchText(plan, new Set())} label="Copy all rules" copiedLabel="Copied rules" />
              <button type="button" onClick={() => setRulesOpen(true)} className="btn-quiet h-11 px-5 text-[15px]">
                Choose rules
              </button>
            </>
          )
        }
      />

      <div className="space-y-5 sm:space-y-6">
        <SmoothTab
          tabsOnly
          // On a phone the strip runs to the screen edge, so a cut-off tab reads as "scroll".
          className="-mx-5 max-w-none px-5 sm:mx-0 sm:max-w-full sm:px-px lg:hidden"
          controls="evidence"
          label="Problems"
          items={cases.map((c) => ({ id: c.id, title: c.name }))}
          value={open.id}
          onChange={(id) => onCategoryChange(id as DiagCategory)}
        />

        <Panel id="evidence" aria-label={open.name} className="md:grid-cols-2 lg:grid-cols-[18rem_minmax(0,9fr)_minmax(0,11fr)]">
          <ul aria-label="Problems" className="hidden flex-col gap-px lg:flex">
            {cases.map((c) => (
              <li key={c.id} className="flex flex-1 bg-card">
                <CaseRow item={c} selected={c.id === open.id} onSelect={() => onCategoryChange(c.id)} />
              </li>
            ))}
          </ul>
          <CaseDial key={view} item={open} at={at} onSelect={setAt} />
          {/* Every case is laid out in the same cell, so the panel is as tall as the tallest and never resizes. */}
          <Cell className="grid">
            {cases.map((c) => (
              <Layer key={c.id} active={c.id === open.id} className="flex flex-col">
                <CaseText item={c} at={c.id === open.id ? at : 0} onSelect={setAt} />
              </Layer>
            ))}
          </Cell>
          {plan.length > 0 && (
            <div className="grid bg-card md:col-span-full">
              {cases.map((c) => {
                const fix = plan.find((f) => f.category === c.id);
                return (
                  <Layer key={c.id} active={c.id === open.id}>
                    {fix ? <FixStrip fix={fix} onOpen={() => setFixId(fix.id)} /> : <NoFix within={within} />}
                  </Layer>
                );
              })}
            </div>
          )}
        </Panel>

        {exhibits.length > 0 && (
          <Panel aria-label="Evidence" className={cn(exhibits.length > 1 && "lg:grid-cols-2")}>
            {exhibits.map((x, i) => (
              <Cell
                key={`${view}-${x.title}`}
                title={x.title}
                note={x.note}
                right={x.right}
                className={cn(exhibits.length > 1 && exhibits.length % 2 === 1 && i === exhibits.length - 1 && "lg:col-span-full")}
              >
                {x.body}
              </Cell>
            ))}
          </Panel>
        )}
      </div>

      <FixDrawer
        plan={plan}
        openId={fixId}
        onOpen={setFixId}
        onEvidence={(f) => {
          setFixId(null);
          onJump({ page: "diagnostics", category: f.category, sectionId: "evidence" });
        }}
      />
      <RulesDrawer plan={plan} open={rulesOpen} onClose={() => setRulesOpen(false)} />
    </div>
  );
}

function CaseRow({ item, selected, onSelect }: { item: Case; selected: boolean; onSelect: () => void }) {
  const Icon = CATEGORY_ICON[item.id];
  return (
    <button
      type="button"
      aria-pressed={selected}
      onPointerMove={trackLight}
      onClick={onSelect}
      className={cn(
        "ic-light flex w-full cursor-pointer items-center gap-3.5 px-5 py-4 text-left -outline-offset-2 transition-colors duration-200",
        selected && "bg-ink text-paper"
      )}
    >
      <Icon aria-hidden="true" className={cn("size-[18px] shrink-0", !selected && "text-muted")} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium tracking-[-0.015em]">{item.name}</span>
        <span className={cn("block truncate text-[13.5px]", selected ? "text-paper/70" : "text-muted")}>{item.note}</span>
      </span>
      <span className={cn("shrink-0 text-[18px] font-semibold tracking-[-0.035em]", item.alert && !selected && "text-accent-text")}>
        {item.figure}
      </span>
    </button>
  );
}

const segmentsOf = (parts: readonly DialPart[]) =>
  parts.map((p, i) => ({
    name: p.label,
    amount: p.value,
    note: p.note,
    stroke: STROKES[p.tone][shadeOf(parts, i)],
    dot: FILLS[p.tone][shadeOf(parts, i)],
  }));

/** The dial. A case with nothing to split shows its figure in a box the size of the dial, so the cell never resizes. */
function CaseDial({ item, at, onSelect }: { item: Case; at: number; onSelect: (i: number) => void }) {
  const { parts } = item;
  const index = Math.min(at, Math.max(0, parts.length - 1));
  // The ring compares this array by its values, but a fresh one each render would still restart its layout work.
  const segments = useMemo(() => segmentsOf(parts), [parts]);
  return (
    <div className="flex items-center justify-center bg-card p-6 sm:p-8">
      <div className="grid w-full max-w-[19rem] place-items-center">
        <div aria-hidden="true" className="aspect-square w-full [grid-area:1/1]" />
        <div className="w-full [grid-area:1/1]">
          {parts.length > 0 ? (
            <SpendingRing label={item.dialLabel} categories={segments} format={item.format} value={index} onSelect={onSelect} legend={false} ringClassName="max-w-[19rem]" />
          ) : (
            <p className="text-center text-[46px] font-semibold tracking-[-0.045em]">{item.figure}</p>
          )}
        </div>
      </div>
    </div>
  );
}

/** The same parts as the dial, as a list. Picking one turns the dial. */
function CaseText({ item, at, onSelect }: { item: Case; at: number; onSelect: (i: number) => void }) {
  const { parts } = item;
  const total = parts.reduce((a, p) => a + p.value, 0);
  const index = Math.min(at, Math.max(0, parts.length - 1));
  const segments = useMemo(() => segmentsOf(parts), [parts]);
  return (
    <>
      <h2 className="text-[24px] font-semibold leading-tight tracking-[-0.035em] text-balance">{item.title}</h2>
      <p className="mt-2 max-w-[52ch] text-pretty text-muted">{item.body}</p>
      {parts.length > 1 && (
        <ul aria-label={item.dialLabel} className="mt-5 border-b border-rule">
          {parts.map((p, i) => (
            <li key={p.label} className="border-t border-rule">
              <button
                type="button"
                aria-pressed={i === index}
                onClick={() => onSelect(i)}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-3 py-2.5 text-left text-[14.5px] transition-colors",
                  i === index ? "text-ink" : "text-muted hover:text-ink"
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn("h-4 shrink-0 rounded-[1px] transition-[width] duration-200", segments[i].dot, i === index ? "w-2.5" : "w-[3px]")}
                />
                <span className="min-w-0 flex-1 truncate">{p.label}</span>
                <span className="shrink-0 font-mono text-[13px]">{pct(p.value, total)}</span>
                <span className="w-20 shrink-0 text-right font-mono text-[13px] text-ink">{item.format(p.value)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {item.facts.length > 0 && (
        <dl className="mt-auto grid grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-x-5 gap-y-4 pt-6">
          {item.facts.map((f) => (
            <div key={f.label} className="min-w-0">
              <dt className="text-[13.5px] leading-snug text-muted">{f.label}</dt>
              <dd className="mt-0.5 text-[15px] font-medium leading-snug tracking-[-0.015em] [overflow-wrap:anywhere]">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

function NoFix({ within }: { within: string }) {
  return (
    <div className="p-5 sm:p-7">
      <p className="text-[14px] text-muted">The fix</p>
      <h3 className="mt-1 text-[21px] font-semibold leading-tight tracking-[-0.03em] text-balance">Nothing to change here</h3>
      <p className="mt-2 text-pretty text-muted">No rule for this would have saved anything in {within}.</p>
    </div>
  );
}

function FixStrip({ fix, onOpen }: { fix: ActionFix; onOpen: () => void }) {
  return (
    <div className="grid h-full grid-cols-1 gap-6 p-5 sm:p-7 lg:grid-cols-2 lg:items-stretch lg:gap-10">
      <div className="flex flex-col">
        <p className="text-[14px] text-muted">The fix</p>
        <h3 className="mt-1 text-[21px] font-semibold leading-tight tracking-[-0.03em] text-balance">{fix.title}</h3>
        <p className="mt-2 text-pretty text-muted">{fix.why}</p>
        <div className="mt-auto flex flex-wrap gap-2.5 pt-5">
          <CopyButton variant="primary" text={fix.snippet} label={fix.copyLabel} className="h-10 px-4 text-[14px]" />
          <button type="button" onClick={onOpen} className="btn-quiet h-10 px-4 text-[14px]">
            Open
          </button>
        </div>
      </div>
      <div className="flex min-w-0 flex-col rounded-[14px] bg-code-bg px-4 py-3.5">
        <p className="text-[13.5px] text-muted">{fix.where}</p>
        <pre className="mt-2 max-h-40 flex-1 overflow-auto font-mono text-[12.5px] leading-[1.65] whitespace-pre-wrap [overflow-wrap:anywhere]">{fix.snippet}</pre>
      </div>
    </div>
  );
}

// ---- exhibits ------------------------------------------------------------------------------------------------------

function buildExhibits(id: DiagCategory, { data, agent, meas }: BenchProps): Exhibit[] {
  const ins = data.insights;
  const several = agent === "all";
  const who = (tool: Tool, text: string) => (several ? `${TOOL_META[tool].name}, ${text}` : text);

  if (id === "cache") {
    const worstOf = (c: (typeof ins.cacheForensics)[number]) => (c.worstBreak ? meas.pick(c.worstBreak.extraUsd, c.worstBreak.lostTokens) : 0);
    const list = ins.cacheForensics.filter((c) => matchesAgent(c.tool, agent)).sort((a, b) => worstOf(b) - worstOf(a));
    if (list.every((c) => c.breaks === 0)) return [];
    return [
      { title: "When it broke", body: <WhenItHappened data={data} agent={agent} meas={meas} field="breaks" words={["break", "breaks"]} /> },
      {
        title: "The worst one for each agent",
        body: (
          <ul>
            {list.map((c) => (
              <li key={c.tool} className="flex items-start gap-3.5 border-t border-rule py-4">
                <AgentMark tool={c.tool} className="mt-0.5 size-5" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{TOOL_META[c.tool].name}</span>
                  <span className="mt-0.5 block text-[14px] text-pretty text-muted">
                    {c.worstBreak
                      ? `${before(c.worstBreak.cause, c.worstBreak.gapMs)} in ${shortProject(c.worstBreak.project)}, ${when(c.worstBreak.ts)}. ${compact(c.worstBreak.prevCtx)} tokens went out again.`
                      : "No breaks in this range."}
                  </span>
                </span>
                <span className={cn("shrink-0 text-[18px] font-semibold tracking-[-0.03em]", c.worstBreak && "text-accent-text")}>
                  {meas.short(worstOf(c))}
                </span>
              </li>
            ))}
          </ul>
        ),
      },
    ];
  }

  if (id === "friction") {
    const cost = (c: { recoveryUsd: number; recoveryTokens: number }) => meas.pick(c.recoveryUsd, c.recoveryTokens);
    const clusters = ins.errorClusters.clusters.filter((c) => matchesAgent(c.tool, agent)).sort((a, b) => cost(b) - cost(a) || b.errors - a.errors);
    const errors = ins.errorClusters.byTool.filter((e) => matchesAgent(e.tool, agent)).reduce((a, e) => a + e.totalErrors, 0);
    if (errors === 0) return [];
    const priced = (clusters[0] ? cost(clusters[0]) : 0) > 0;
    const streaks = ins.errorClusters.retryStreaks.filter((s) => matchesAgent(s.tool, agent));
    const longest = Math.max(1, ...streaks.map((s) => s.turns));
    return [
      { title: "When calls failed", body: <WhenItHappened data={data} agent={agent} meas={meas} field="errorTurns" words={["turn after a failure", "turns after a failure"]} /> },
      {
        title: "Tools that keep failing",
        body:
          clusters.length > 0 ? (
            <BarRows
              label="Failing tools"
              initial={5}
              rows={clusters.map((c) => ({
                key: `${c.tool}-${c.name}`,
                label: c.name,
                mono: true,
                sub: who(c.tool, c.dominantCategory === "other" ? "mixed causes" : `mostly ${ERR_CAT[c.dominantCategory].toLowerCase()}`),
                value: meas.short(cost(c)),
                valueNote: plural(c.errors, ["failure", "failures"]),
                pct: priced ? (100 * cost(c)) / cost(clusters[0]) : (100 * c.errors) / Math.max(1, clusters[0].errors),
                alert: true,
              }))}
            />
          ) : (
            <Empty>No tool failed five times or more.</Empty>
          ),
      },
      ...(streaks.length > 0
        ? [
            {
              title: "Stuck in a loop",
              note: "The same tool, failing turn after turn. Each square is one try.",
              body: (
                <ul className="grid gap-x-10 sm:grid-cols-2">
                  {streaks.slice(0, 8).map((s, i) => (
                    <li key={`${s.session}-${i}`} className="flex items-center gap-4 border-t border-rule py-3.5">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-[13.5px]">{s.name}</span>
                        <span className="block truncate text-[13.5px] text-muted">{who(s.tool, `${int(s.turns)} in a row`)}</span>
                      </span>
                      <span aria-hidden="true" className="flex flex-wrap justify-end gap-[3px]">
                        {Array.from({ length: Math.min(12, Math.round((s.turns / longest) * Math.min(12, longest))) }, (_, k) => (
                          <span key={k} className="size-2.5 rounded-[2.5px] bg-accent" />
                        ))}
                      </span>
                      <span className="w-14 shrink-0 text-right font-mono text-[13px]">{meas.short(cost(s))}</span>
                    </li>
                  ))}
                </ul>
              ),
            },
          ]
        : []),
    ];
  }

  if (id === "schema") {
    const tax = matchesAgent("claude", agent) ? ins.schemaTax.claude : null;
    const ag = matchesAgent("antigravity", agent) ? ins.schemaTax.antigravity : null;
    return [
      ...(tax && tax.avgDeclaredTools > 0
        ? [
            {
              title: "Tools loaded, tools called",
              note: `In a typical Claude Code session. Each dot is a tool${tax.avgDeclaredTools > 240 ? ", or a few" : ""}.`,
              body: (
                <>
                  <DotCount
                    total={tax.avgDeclaredTools}
                    filled={Math.max(0, tax.avgDeclaredTools - tax.avgUnusedTools)}
                    cap={240}
                    dotClassName="size-2.5"
                    className="h-auto gap-[7px]"
                  />
                  <p className="mt-6 text-[19px] font-semibold tracking-[-0.03em]">
                    {int(tax.avgDeclaredTools)} loaded, {int(tax.avgDeclaredTools - tax.avgUnusedTools)} called
                  </p>
                  <p className="mt-1 text-[14px] text-muted">{Math.round(tax.avgUnusedShare * 100)}% of what loads is never touched.</p>
                </>
              ),
            },
          ]
        : []),
      ...(tax && tax.mcpServers.length > 0 ? [{ title: "MCP servers", note: "Tokens each one adds to every turn.", body: <Servers tax={tax} /> }] : []),
      ...(ag && ag.topMcpTools.length > 0
        ? [
            {
              title: "Antigravity MCP calls",
              body: (
                <BarRows
                  label="Antigravity MCP tools"
                  initial={5}
                  rows={ag.topMcpTools.map((m) => ({
                    key: m.name,
                    label: m.name,
                    mono: true,
                    value: plural(m.calls, ["call", "calls"]),
                    pct: (100 * m.calls) / Math.max(1, ag.topMcpTools[0].calls),
                  }))}
                />
              ),
            },
          ]
        : []),
    ];
  }

  if (id === "payloads") {
    const p = activePayloadStats(ins.payloadBloat, agent);
    const growth = ins.toolBloat.filter((t) => matchesAgent(t.tool, agent));
    const largest = ins.payloadBloat.topPayloads.filter((t) => matchesAgent(t.tool, agent));
    const repeats = p.fileReads.topRepeated;
    const widest = Math.max(1, ...largest.map((j) => j.bytes));
    const lists: Exhibit[] = [
      {
        title: "Largest results",
        note: "And how many turns carried them afterwards.",
        body: (
          <BarRows
            label="Largest results"
            initial={6}
            rows={largest.map((j, i) => ({
              key: `${j.session}-${j.ts}-${i}`,
              label: j.path ? `${j.toolName} ${baseName(j.path)}` : j.toolName,
              mono: true,
              sub: who(j.tool, `then sent again on ${plural(j.remainingTurns, ["turn", "turns"])}`),
              value: fmtBytes(j.bytes),
              valueNote: `${compact(j.amplifiedTokens)} tokens`,
              pct: (100 * j.bytes) / widest,
            }))}
          />
        ),
      },
      {
        title: "Files read over and over",
        note: "Whole-file reads are the costly ones.",
        body: (
          <BarRows
            label="Files read again"
            initial={6}
            rows={repeats.map((r) => ({
              key: `${r.tool}-${r.path}`,
              label: baseName(r.path),
              mono: true,
              sub: who(r.tool, `${int(r.wholeFileReads)} of them whole-file`),
              value: plural(r.totalReads, ["read", "reads"]),
              valueNote: fmtBytes(r.totalBytes),
              pct: (100 * r.totalReads) / Math.max(1, repeats[0].totalReads),
            }))}
          />
        ),
      },
      {
        title: "What grows the conversation",
        note: "Tokens each tool's calls added to the context.",
        body: (
          <BarRows
            label="Context added by tool"
            initial={6}
            rows={growth.map((t) => ({
              key: `${t.tool}-${t.name}`,
              label: t.name,
              mono: true,
              sub: who(t.tool, plural(t.calls, ["call", "calls"])),
              value: compact(t.addedTokens),
              valueNote: `${compact(t.avgAddedTokens)} a call`,
              pct: (100 * t.addedTokens) / Math.max(1, growth[0].addedTokens),
            }))}
          />
        ),
      },
    ];
    return lists.filter((_, i) => [largest, repeats, growth][i].length > 0);
  }

  const sessions = ins.waitTime.topSessions.filter((s) => matchesAgent(s.tool, agent));
  const launches = matchesAgent("antigravity", agent) ? ins.subagentRouting.antigravityLaunches : null;
  const claude = matchesAgent("claude", agent) ? ins.subagentRouting.claudeSubagents : null;
  return [
    ...(sessions.length > 0
      ? [
          {
            title: "Slowest sessions",
            body: (
              <BarRows
                label="Slowest sessions"
                initial={6}
                rows={sessions.map((s): BarRow => ({
                  key: `${s.tool}-${s.session}`,
                  label: shortProject(s.project),
                  sub: who(s.tool, `${modelLabel(s.model)}${s.isSubagent ? ", subagent" : ""}`),
                  value: fmtDuration(s.totalMs),
                  valueNote: plural(s.events, ["turn", "turns"]),
                  pct: (100 * s.totalMs) / Math.max(1, sessions[0].totalMs),
                }))}
              />
            ),
          },
        ]
      : []),
    ...(launches && launches.total > 0
      ? [
          {
            title: "Models picked for subagents",
            note: `${plural(launches.total, ["Antigravity launch", "Antigravity launches"])}.`,
            body: (
              <BarRows
                label="Subagent models"
                initial={6}
                rows={launches.byModel.map((m) => ({
                  key: m.model,
                  label: m.model === "inherit" ? "Inherited your main model" : m.model,
                  mono: m.model !== "inherit",
                  value: int(m.count),
                  valueNote: `${Math.round(m.share * 100)}%`,
                  pct: m.share * 100,
                }))}
              />
            ),
          },
        ]
      : []),
    ...(claude && claude.events > 0
      ? [
          {
            title: meas.unit === "usd" ? "Claude Code subagent spend" : "Claude Code subagent tokens",
            body: (
              <BarRows
                label="Claude Code subagent models"
                initial={6}
                rows={claude.byModel.map((m) => ({
                  key: m.model,
                  label: m.label,
                  sub: `${m.tier === "unknown" ? "Unranked" : `${m.tier[0].toUpperCase()}${m.tier.slice(1)}`} tier`,
                  value: meas.short(meas.pick(m.valueUsd, m.tokens)),
                  valueNote: plural(m.events, ["turn", "turns"]),
                  pct: meas.unit === "usd" ? m.shareOfValue * 100 : (100 * m.tokens) / Math.max(1, claude.tokens),
                }))}
              />
            ),
          },
        ]
      : []),
  ];
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-muted">{children}</p>;

/** One row of bars per agent, for something counted in the activity timeline. */
function WhenItHappened({
  data,
  agent,
  meas,
  field,
  words,
}: BenchProps & { field: "breaks" | "errorTurns"; words: readonly [string, string] }) {
  const slices = useMemo(() => timeSlices(data), [data]);
  const tools = data.tools.filter((t) => t.found && matchesAgent(t.tool, agent)).map((t) => t.tool);
  const of = (i: number, tool: Tool) => slices[i].tools[tool]?.[field] ?? 0;
  const most = Math.max(1, ...slices.flatMap((_, i) => tools.map((t) => of(i, t))));
  const total = (tool: Tool) => slices.reduce((a, _, i) => a + of(i, tool), 0);
  const rows: UptimeRow[] = tools
    .filter((t) => total(t) > 0)
    .map((t) => ({
      name: TOOL_META[t].name,
      icon: <AgentMark tool={t} className="size-4" />,
      value: int(total(t)),
      cells: slices.map((_, i) => (of(i, t) > 0 ? { level: of(i, t) / most, marked: 1 } : { level: null })),
    }));
  const worst = slices.reduce((best, _, i) => (tools.reduce((a, t) => a + of(i, t), 0) > tools.reduce((a, t) => a + of(best, t), 0) ? i : best), 0);
  const line = (i: number) => {
    const n = tools.reduce((a, t) => a + of(i, t), 0);
    const cost = tools.reduce((a, t) => a + (slices[i].tools[t]?.[meas.wasteField] ?? 0), 0);
    return (
      <>
        {slices[i].title}: <span className={n > 0 ? "text-accent-text" : "text-ink"}>{n > 0 ? plural(n, words) : "none"}</span>
        {n > 0 && cost > 0 && `, ${meas.text(cost)} wasted in all`}
      </>
    );
  };
  return (
    <UptimeCard
      label={`${words[1]} by agent over time`}
      rows={rows}
      describe={(i) => (i === null ? <>Worst stretch was {line(worst)}</> : line(i))}
      startLabel={shortDay(slices[0]?.start ?? data.range.from)}
      endLabel="Now"
    />
  );
}

function Servers({ tax }: { tax: NonNullable<UsageData["insights"]["schemaTax"]["claude"]> }) {
  const [view, setView] = useState<"idle" | "all">(tax.lowUseServers.length > 0 ? "idle" : "all");
  const servers = view === "idle" ? tax.lowUseServers : tax.mcpServers;
  const widest = Math.max(1, ...servers.map((s) => s.schemaTokensPerTurn));
  return (
    <>
      {tax.lowUseServers.length > 0 && (
        <Choice
          label="MCP servers shown"
          value={view}
          onChange={setView}
          options={[
            { id: "idle", label: "Barely used" },
            { id: "all", label: "All" },
          ]}
          className="-mt-2 mb-1"
        />
      )}
      <BarRows
        key={view}
        label="MCP servers"
        initial={6}
        rows={servers.map((s) => ({
          key: s.server,
          label: serverLabel(s.server),
          mono: true,
          sub: `${plural(s.declaredTools, ["tool", "tools"])}, ${s.calls === 0 ? "never called" : plural(s.calls, ["call", "calls"])}`,
          value: compact(s.schemaTokensPerTurn),
          valueNote: "tokens a turn",
          pct: (100 * s.schemaTokensPerTurn) / widest,
          // In the idle-only list every row would be coral, which says nothing.
          alert: s.lowUse && view === "all",
        }))}
      />
    </>
  );
}

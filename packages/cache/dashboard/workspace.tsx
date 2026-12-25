import { useMemo, useState } from "react";
import ActivityTerrain, { type TerrainCell } from "@/components/kokonutui/activity-terrain";
import AIFileTree, { type TreeFile } from "@/components/kokonutui/ai-file-tree";
import { cn } from "@/lib/utils";
import type { UsageData } from "../src/usage";
import { type SpendKind, spendParts } from "../src/session-spend";
import type { SessionSummary } from "../src/usage-insights";
import {
  type AgentFilter,
  baseName,
  busiestStretch,
  compact,
  DAYS,
  type FindingTarget,
  fmtDuration,
  fmtSharePct,
  hourName,
  int,
  matchesAgent,
  modelLabel,
  pct,
  plural,
  RANGE_META,
  shortProject,
  tokens,
  TOOL_META,
  usd,
  when,
} from "./model";
import { type BarRow, BarRows, Choice, CopyButton, Hero, PageHead, TextLink } from "./ui";
import { useMeasure } from "./unit";
import { AgentMark, Cell, Panel, trackLight } from "./visuals";
import { Wavetable } from "./wavetable";

interface WorkspaceProps {
  data: UsageData;
  agent: AgentFilter;
  onJump: (target: FindingTarget) => void;
}

const names = (tools: readonly (keyof typeof TOOL_META)[]) => tools.map((t) => TOOL_META[t].name).join(", ");

export function WorkspaceView({ data, agent, onJump }: WorkspaceProps) {
  const meas = useMeasure();
  const { within } = RANGE_META[data.range.key];
  const tools = data.tools.filter((t) => matchesAgent(t.tool, agent));
  const sessionCount = tools.reduce((a, t) => a + t.totals.sessions, 0);
  const turns = tools.reduce((a, t) => a + t.totals.events, 0);
  const sessions = useMemo(
    () =>
      data.insights.sessions
        .filter((s) => matchesAgent(s.tool, agent))
        .sort((a, b) => meas.pick(b.valueUsd, b.tokens) - meas.pick(a.valueUsd, a.tokens))
        .slice(0, 8),
    [data.insights.sessions, agent, meas]
  );
  const files = useMemo(() => data.insights.hotFiles.filter((f) => f.tools.some((t) => matchesAgent(t, agent))).slice(0, 10), [data.insights.hotFiles, agent]);

  const projects = useMemo(() => {
    const byName = new Map<string, { project: string; usd: number; tokens: number; events: number }>();
    for (const p of data.byProject) {
      if (!matchesAgent(p.tool, agent)) continue;
      const cur = byName.get(p.project) ?? { project: p.project, usd: 0, tokens: 0, events: 0 };
      cur.usd += p.valueUsd;
      cur.tokens += p.tokens;
      cur.events += p.events;
      byName.set(p.project, cur);
    }
    return [...byName.values()].sort((a, b) => meas.pick(b.usd, b.tokens) - meas.pick(a.usd, a.tokens) || b.events - a.events);
  }, [data.byProject, agent, meas]);

  if (turns === 0) {
    return <Hero lead="No sessions." body={`Nothing logged in ${within}${agent === "all" ? "" : ` for ${TOOL_META[agent].name}`}. Try a wider range.`} />;
  }

  // Model rows carry the other unit as their note, so tokens and dollars can be read against each other.
  const amount = (x: { valueUsd: number; tokens: number }) => meas.pick(x.valueUsd, x.tokens);
  const other = (x: { valueUsd: number; tokens: number }) => (meas.unit === "usd" ? `${compact(x.tokens)} tokens` : usd(x.valueUsd));
  const branches = data.insights.byBranch
    .filter((b) => b.tools.some((t) => matchesAgent(t, agent)))
    .sort((a, b) => amount(b) - amount(a));
  const models = data.byModel.filter((m) => matchesAgent(m.tool, agent)).sort((a, b) => amount(b) - amount(a) || b.tokens - a.tokens);
  const widest = Math.max(1e-6, models[0] ? amount(models[0]) : 0);
  const lists: { id: string; title: string; note: string; empty: string; rows: BarRow[] }[] = [
    {
      id: "projects",
      title: "Projects",
      note: "By the folder each session ran in.",
      empty: "No project folders logged.",
      rows: projects.map((p) => ({
        key: p.project,
        label: shortProject(p.project),
        sub: p.project,
        value: meas.short(meas.pick(p.usd, p.tokens)),
        valueNote: plural(p.events, ["turn", "turns"]),
        pct: (100 * meas.pick(p.usd, p.tokens)) / Math.max(1e-6, meas.pick(projects[0].usd, projects[0].tokens)),
      })),
    },
    {
      id: "branches",
      title: "Branches",
      note: "Antigravity does not log one.",
      empty: "No git branches logged.",
      rows: branches.map((b) => ({
        key: b.branch,
        label: b.branch,
        mono: true,
        sub: `${names(b.tools)}, ${plural(b.sessions, ["session", "sessions"])}`,
        value: meas.short(amount(b)),
        valueNote: plural(b.events, ["turn", "turns"]),
        pct: (100 * amount(b)) / Math.max(1e-6, amount(branches[0])),
      })),
    },
    {
      id: "models",
      title: "Models",
      note: meas.unit === "usd" ? "By the model that answered, with its tokens." : "By the model that answered, with its API price.",
      empty: "No models logged.",
      rows: models.map((m) => ({
        key: `${m.tool}-${m.model}`,
        label: modelLabel(m.model),
        sub: modelLabel(m.model) === m.model ? TOOL_META[m.tool].name : `${TOOL_META[m.tool].name}, ${m.model}`,
        value: meas.unit === "tokens" ? compact(m.tokens) : m.priced ? usd(m.valueUsd) : "No price",
        valueNote: meas.unit === "tokens" && !m.priced ? "No price" : other(m),
        pct: (100 * amount(m)) / widest,
      })),
    },
  ];
  const hasHours = data.insights.rhythm.some((row) => row.some((v) => v > 0));

  return (
    <div>
      <PageHead
        title={`${plural(sessionCount, ["session", "sessions"])} in ${plural(projects.length, ["folder", "folders"])}`}
        body={`${plural(turns, ["turn", "turns"])} in ${within}. Pick a session to see how its context grew.`}
      />
      <div className="space-y-5 sm:space-y-6">
        {sessions.length > 0 && <Sessions key={`${agent}-${data.range.key}`} sessions={sessions} onJump={onJump} />}

        {(hasHours || files.length > 0) && (
          <Panel className={cn(hasHours && files.length > 0 && "lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]")}>
            {hasHours && <Hours data={data} scoped={agent !== "all" && data.tools.filter((t) => t.found).length > 1} />}
            {files.length > 0 && <Files files={files} />}
          </Panel>
        )}

        <Panel className="lg:grid-cols-3">
          {lists.map((l) => (
            <div key={l.id} id={l.id} className="flex">
              <Cell title={l.title} note={l.note} className="w-full">
                {l.rows.length > 0 ? <BarRows label={l.title} rows={l.rows} initial={5} /> : <p className="text-muted">{l.empty}</p>}
              </Cell>
            </div>
          ))}
        </Panel>
      </div>
    </div>
  );
}

// ---- sessions ------------------------------------------------------------------------------------------------------

/** What to call a session: its title, or the folder it ran in when its log has nothing to go by. */
const sessionName = (s: SessionSummary): string => s.title ?? shortProject(s.project);

const SPEND_TONE: Record<SpendKind, string> = { cacheRead: "bg-ink/75", cacheWrite: "bg-ink/40", input: "bg-ink/20", output: "bg-signal" };

/** The session's resume brief: what was asked, where it stopped and what changed, to paste into a fresh thread. */
async function fetchBrief(s: SessionSummary): Promise<string> {
  const res = await fetch(`/_inferencache/brief?${new URLSearchParams({ tool: s.tool, session: s.session })}`);
  if (!res.ok) throw new Error(`brief: ${res.status}`);
  return ((await res.json()) as { brief: string }).brief;
}

/** What the session's cost, or its tokens, went on. None of it is waste by itself, so none of it is coral. */
function Spend({ session: s }: { session: SessionSummary }) {
  const meas = useMeasure();
  const dollars = meas.unit === "usd" ? s.spend.usd : null;
  const parts = dollars ? spendParts(dollars, "usd") : spendParts(s.spend.tokens, "tokens");
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  const label: Record<SpendKind, string> = {
    cacheRead: "Re-reading context",
    cacheWrite: "Storing context",
    input: "New input",
    output: `${s.tool === "claude" ? "Claude" : TOOL_META[s.tool].name}'s output`,
  };
  const note =
    meas.unit === "tokens" || s.spend.unpricedTokens === 0
      ? null
      : dollars
        ? `${tokens(s.spend.unpricedTokens)} unpriced`
        : "No list price";
  return (
    <section aria-label="Where it went" className="mt-6">
      <div className="flex justify-between gap-x-6 text-[14px] text-muted">
        <h4 className="shrink-0">Where {dollars ? "the cost" : "the tokens"} went</h4>
        {note && <p className="truncate">{note}</p>}
      </div>
      <div aria-hidden="true" className="mt-2.5 flex h-2.5 gap-px overflow-hidden rounded-[3px]">
        {parts.map((p) => (
          <span key={p.kind} className={SPEND_TONE[p.kind]} style={{ width: `${(100 * p.value) / total}%` }} />
        ))}
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        {parts.map((p) => (
          <div key={p.kind}>
            <dt className="flex items-center gap-2 text-[13.5px] text-muted">
              <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-[2px]", SPEND_TONE[p.kind])} />
              {label[p.kind]}
            </dt>
            <dd className="mt-0.5 text-[17px] font-semibold tracking-[-0.03em]">
              {!dollars ? compact(p.shown) : p.shown === 0 ? "<$0.01" : usd(p.shown)}{" "}
              <span className="font-normal text-muted">{fmtSharePct(p.value, total)}</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Sessions({ sessions, onJump }: { sessions: readonly SessionSummary[]; onJump: (target: FindingTarget) => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [scope, setScope] = useState<"all" | "main">("all");
  const [at, setAt] = useState<{ share: number; value: number } | null>(null);

  const mixed = sessions.some((s) => s.isSubagent) && sessions.some((s) => !s.isSubagent);
  const shown = useMemo(() => (scope === "main" ? sessions.filter((s) => !s.isSubagent) : sessions), [sessions, scope]);
  const open = shown.find((s) => s.session === picked) ?? shown[0];
  const ridges = useMemo(() => shown.map((s) => ({ key: s.session, curve: s.growthCurve })), [shown]);
  const meas = useMeasure();
  // A session on a model with no list price didn't cost nothing.
  const cost = (s: SessionSummary) => (meas.unit === "tokens" ? tokens(s.tokens) : s.spend.usd === null ? "No price" : usd(s.valueUsd));

  const pick = (session: string) => {
    setPicked(session);
    // Stacked on a small screen, the detail sits above the list.
    if (window.matchMedia("(max-width: 63.99rem)").matches) {
      document.getElementById("sessions")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  return (
    <Panel id="sessions" aria-label="Sessions" className="lg:grid-cols-[21rem_minmax(0,1fr)] xl:grid-cols-[26rem_minmax(0,1fr)]">
      <div className="flex flex-col bg-card">
        <div className="flex min-h-16 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3.5">
          <h2 className="text-[17px] font-semibold tracking-[-0.025em]">{meas.unit === "usd" ? "Most expensive" : "Most tokens"}</h2>
          {mixed && (
            <Choice
              label="Sessions shown"
              value={scope}
              onChange={setScope}
              options={[
                { id: "all", label: "All" },
                { id: "main", label: "No subagents" },
              ]}
            />
          )}
        </div>
        <ul className="flex flex-1 flex-col">
          {shown.map((s) => {
            const on = s === open;
            return (
              <li key={`${s.tool}-${s.session}`} className="flex flex-1 border-t border-rule">
                <button
                  type="button"
                  aria-pressed={on}
                  onPointerMove={trackLight}
                  onClick={() => pick(s.session)}
                  className={cn(
                    "ic-light flex w-full cursor-pointer items-center gap-3.5 px-5 py-3 text-left -outline-offset-2 transition-colors duration-200",
                    on && "bg-ink text-paper shadow-[inset_4px_0_0_var(--signal)]"
                  )}
                >
                  <AgentMark tool={s.tool} className="size-[18px]" />
                  <span className="min-w-0 flex-1">
                    <span title={s.title ?? undefined} className="block truncate text-[15px] font-medium tracking-[-0.015em]">
                      {sessionName(s)}
                    </span>
                    <span className={cn("block truncate text-[13.5px]", on ? "text-paper/70" : "text-muted")}>
                      {s.isSubagent ? "Subagent, " : ""}
                      {s.title ? `${shortProject(s.project)}, ` : ""}
                      {when(s.end)}
                    </span>
                  </span>
                  <span className="shrink-0 text-[16px] font-semibold tracking-[-0.03em]">{meas.unit === "usd" ? cost(s) : compact(s.tokens)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      <Cell className="flex flex-col max-lg:order-first">
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
          <div className="min-w-0 sm:flex-1">
            <p className="text-[14px] text-muted">
              {TOOL_META[open.tool].name}
              {open.isSubagent ? " subagent" : ""}, {modelLabel(open.model)}
            </p>
            {shown.some((s) => s.title) && (
              // Every title sits in the same spot, so the tallest sets the height and picking a session moves nothing.
              <div className="mt-1 grid">
                {shown.map((s) => (
                  <h3
                    key={`${s.tool}-${s.session}`}
                    aria-hidden={s !== open}
                    className={cn("col-start-1 row-start-1 text-[19px] font-semibold leading-snug tracking-[-0.025em] text-pretty wrap-anywhere", s !== open && "invisible")}
                  >
                    {sessionName(s)}
                  </h3>
                ))}
              </div>
            )}
            <p className="mt-2 text-[clamp(1.75rem,3.2vw,2.5rem)] font-semibold leading-none tracking-[-0.045em]">
              {cost(open)} <span className="text-muted">in {shortProject(open.project)}</span>
            </p>
          </div>
          <div className="sm:text-right">
            <p className="text-[14px] text-muted">{at ? `Turn ${int(Math.max(1, at.share * open.events))} of ${int(open.events)}` : "Peak context"}</p>
            <p className="mt-1 text-[22px] font-semibold leading-none tracking-[-0.035em]">{compact(at ? at.value : open.peakContext)} tokens</p>
          </div>
        </div>

        <Spend session={open} />

        <Wavetable
          key={scope}
          ridges={ridges}
          selected={open.session}
          onSelect={(key) => {
            setPicked(key);
            setAt(null);
          }}
          onScrub={setAt}
          className="mt-6 h-44 sm:h-80"
        />
        <div className="mt-3 flex justify-between text-[13.5px] text-faint">
          <span>First turn</span>
          <span className="hidden sm:inline">Each wave is a session, front to back by {meas.unit === "usd" ? "cost" : "tokens"}. The taller it gets, the more every turn carries.</span>
          <span>Last turn</span>
        </div>

        <dl className="mt-auto grid grid-cols-2 gap-x-6 gap-y-5 pt-7 sm:grid-cols-3 xl:grid-cols-6">
          {[
            { label: "Turns", value: int(open.events) },
            { label: "Active time", value: fmtDuration(open.activeMs) },
            { label: "Started at", value: compact(open.startContext) },
            { label: "Average context", value: compact(open.avgContext) },
            { label: "From cache", value: `${Math.round(open.cacheHitRate * 100)}%` },
            { label: "Cache breaks", value: int(open.cacheBreaks), alert: open.cacheBreaks > 0 },
          ].map((f) => (
            <div key={f.label}>
              <dt className="text-[13.5px] text-muted">{f.label}</dt>
              <dd className={cn("mt-0.5 text-[19px] font-semibold tracking-[-0.03em]", f.alert && "text-accent-text")}>{f.value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-rule pt-5">
          <p className="min-w-0 truncate font-mono text-[13px] text-muted">{open.project}</p>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            {open.cacheBreaks > 0 && (
              <TextLink onClick={() => onJump({ page: "diagnostics", category: "cache", sectionId: "evidence" })}>Why it broke</TextLink>
            )}
            <CopyButton key={`id-${open.session}`} text={open.session} label="Copy session ID" />
            <CopyButton key={`brief-${open.session}`} text={() => fetchBrief(open)} label="Copy resume brief" />
          </div>
        </div>
      </Cell>
    </Panel>
  );
}

// ---- hours and files -----------------------------------------------------------------------------------------------

const HOUR_TICKS = Array.from({ length: 24 }, (_, h) => (h % 6 === 0 ? hourName(h) : ""));

function Hours({ data, scoped }: { data: UsageData; scoped: boolean }) {
  const meas = useMeasure();
  const { findings } = data.insights;
  const rhythm = meas.unit === "usd" ? data.insights.rhythm : data.insights.rhythmTokens;
  const spend = meas.unit === "usd" ? "spend" : "tokens";
  const total = rhythm.flat().reduce((a, v) => a + v, 0);
  const busiest = busiestStretch(Array.from({ length: 24 }, (_, h) => rhythm.reduce((a, row) => a + (row[h] ?? 0), 0)));
  const byDay = rhythm.map((row) => row.reduce((a, v) => a + v, 0));
  const top = Math.max(1e-9, ...byDay);
  const advice = findings.find((f) => f.id.endsWith("-rhythm"))?.action ?? null;
  const readout = (cell: TerrainCell | null) => (
    <>
      <p className="text-[21px] font-semibold leading-tight tracking-[-0.035em]">
        {cell ? `${DAYS[cell.row]}, ${hourName(cell.col)} to ${hourName(cell.col + 1)}` : `${hourName(busiest.start)} to ${hourName(busiest.start + 5)}`}
      </p>
      <p className="mt-0.5 text-[14px] text-muted">
        {cell ? `${meas.text(cell.value)}, ${pct(cell.value, total)} of the total` : `Your busiest five hours, ${pct(busiest.value, total)} of the ${spend}`}
      </p>
    </>
  );
  return (
    <div id="hours" className="flex">
      <Cell className="flex w-full flex-col">
        <h2 className="mb-4 text-[14px] text-muted">When the work happens{scoped ? ", across all agents" : ""}</h2>
        <ActivityTerrain
          grid={rhythm}
          rowLabels={DAYS}
          columnLabels={HOUR_TICKS}
          label={`${meas.unit === "usd" ? "Spend" : "Tokens"} by weekday and hour`}
          readout={readout}
          canvasClassName="h-56 sm:h-96"
        />
        <ul aria-label={`${meas.unit === "usd" ? "Spend" : "Tokens"} by weekday`} className="mt-auto grid grid-cols-7 gap-1 pt-4 min-[22rem]:gap-2 sm:gap-3">
          {byDay.map((v, d) => (
            <li key={DAYS[d]} className="min-w-0">
              <span aria-hidden="true" className="flex h-14 items-end">
                <span className={cn("w-full rounded-[2px]", v === top ? "bg-signal" : "bg-ink/30")} style={{ height: `${Math.max(3, (100 * v) / top)}%` }} />
              </span>
              <span className="mt-2 block text-[13.5px] tracking-tight text-muted">{DAYS[d]}</span>
              <span className="block truncate text-[13.5px] font-medium">{meas.unit === "tokens" ? compact(v) : v >= 10 ? `$${int(v)}` : usd(v)}</span>
            </li>
          ))}
        </ul>
        {advice && <p className="max-w-[60ch] pt-5 text-[14px] text-pretty text-muted">{advice}</p>}
      </Cell>
    </div>
  );
}

/** The folder every path shares, down to its last name, which stays on show as the root of the tree. */
function sharedRoot(paths: readonly string[]): string {
  const split = paths.map((p) => p.split("/").slice(0, -1));
  const first = split[0] ?? [];
  let depth = 0;
  while (depth < first.length && split.every((s) => s[depth] === first[depth])) depth++;
  return depth > 1 ? `${first.slice(0, depth - 1).join("/")}/` : "";
}

function Files({ files }: { files: UsageData["insights"]["hotFiles"] }) {
  const [picked, setPicked] = useState<string | null>(null);
  const root = useMemo(() => sharedRoot(files.map((f) => f.path)), [files]);
  const tree = useMemo<TreeFile[]>(() => files.map((f) => ({ path: f.path.slice(root.length), reads: f.reads, writes: f.writes })), [files, root]);
  const open = files.find((f) => f.path === picked) ?? files[0];
  return (
    <div id="files" className="flex">
      <Cell className="flex w-full flex-col">
        <AIFileTree title="Files they keep touching" files={tree} selected={open.path.slice(root.length)} onSelect={(path) => setPicked(root + path)} />
        <div className="mt-auto pt-5">
          <div className="flex items-start justify-between gap-4 border-t border-rule pt-4">
            <p className="min-w-0 text-[14px] text-muted">
              <span className="block truncate font-medium text-ink">{baseName(open.path)}</span>
              Read {plural(open.reads, ["time", "times"])} and edited {plural(open.writes, ["time", "times"])} over{" "}
              {plural(open.sessions, ["session", "sessions"])} in {names(open.tools)}.
            </p>
            <CopyButton key={open.path} text={open.path} label="Copy path" />
          </div>
        </div>
      </Cell>
    </div>
  );
}

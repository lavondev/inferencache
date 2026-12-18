import { AppWindow, Cloud, Inbox, type LucideIcon, Search, Waypoints } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import MetricCard, { type MetricPoint } from "@/components/kokonutui/metric-card";
import SpendingRing from "@/components/kokonutui/spending-ring";
import StackedEmptyState from "@/components/kokonutui/stacked-empty-state";
import { cn } from "@/lib/utils";
import type { DashboardData, RecentRequest } from "../src/dashboard-data";
import type { Outcome } from "../src/report";
import {
  axisLabel,
  bucketTitle,
  changeDelta,
  compact,
  fmtDuration,
  int,
  modelLabel,
  pct,
  periodText,
  plural,
  providerName,
  RANGE_META,
  SHADOW_REASONS,
  usd,
  when,
} from "./model";
import { BarRows, Choice, CopyButton, Drawer, DrawerPart, DrawerTitle, Facts, Hero, Note, PageHead, Select, Snippet } from "./ui";
import { Cell, DotCount, MicroBars, MicroSplit, Panel } from "./visuals";

interface ShadowProps {
  data: DashboardData;
  onOpenOverview: () => void;
  onRefresh: () => void;
}

const START = "npx @inferencache/cache start";
// The proxy takes Anthropic calls at its root and OpenAI calls under /openai/v1 (proxy.ts).
const ENV = ["export ANTHROPIC_BASE_URL=http://localhost:8787", "export OPENAI_BASE_URL=http://localhost:8787/openai/v1"].join("\n");

const OUTCOME: Record<Outcome, { label: string; title: string; detail: string }> = {
  exact: {
    label: "Exact repeat",
    title: "A cache would have answered this",
    detail: "The same request, with the same model and setup, had already gone through.",
  },
  normalized: {
    label: "Same words",
    title: "A cache would have answered this",
    detail: "The same question had already been asked in this setup. Only capitals or punctuation differ.",
  },
  near: {
    label: "Near repeat",
    title: "Close to an earlier question",
    detail: "It shares at least 70% of its words with a recent one. Worth a look, but it is not counted as a saving.",
  },
  miss: { label: "New", title: "Nothing to reuse", detail: "No earlier request in the log matches this one." },
  ineligible: { label: "Not cacheable", title: "Left out", detail: "" },
};

const OUTCOME_TONE: Record<Outcome, { stroke: string; dot: string }> = {
  exact: { stroke: "stroke-accent", dot: "bg-accent" },
  normalized: { stroke: "stroke-accent/55", dot: "bg-accent/55" },
  near: { stroke: "stroke-ink/85", dot: "bg-ink/85" },
  miss: { stroke: "stroke-ink/42", dot: "bg-ink/42" },
  ineligible: { stroke: "stroke-ink/20", dot: "bg-ink/20" },
};

const isRepeat = (o: Outcome) => o === "exact" || o === "normalized";

export function ShadowView({ data, onOpenOverview, onRefresh }: ShadowProps) {
  const [model, setModel] = useState<string | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<Verdict>("all");
  const { exact, normalized, nearRepeats, totals, ineligible } = data.report;

  const outcomes = useMemo(() => {
    const skipped = ineligible.reduce((a, r) => a + r.count, 0);
    const counts: Record<Outcome, number> = {
      exact: exact.hits,
      normalized: normalized.hits,
      near: nearRepeats.hits,
      miss: Math.max(0, totals.eligible - exact.hits - normalized.hits - nearRepeats.hits),
      ineligible: skipped,
    };
    return (Object.keys(OUTCOME) as Outcome[])
      .filter((o) => counts[o] > 0)
      .map((o) => ({ id: o, name: OUTCOME[o].label, amount: counts[o], ...OUTCOME_TONE[o] }));
  }, [exact.hits, normalized.hits, nearRepeats.hits, totals.eligible, ineligible]);

  if (data.loggedRequests === 0) return <NoTraffic onOpenOverview={onOpenOverview} onRefresh={onRefresh} />;

  const { within, label } = RANGE_META[data.range.key];
  const { timeline } = data.report;

  if (totals.requests === 0) {
    return (
      <Hero
        lead="No requests."
        body={`Nothing went through the proxy in ${within}. The log holds ${plural(data.loggedRequests, ["older request", "older requests"])}. Try a wider range.`}
      />
    );
  }

  const hits = exact.hits + normalized.hits;
  const saved = exact.savedUsd + normalized.savedUsd;
  const savedMs = exact.savedMs + normalized.savedMs;
  const before = periodText(data.previous, timeline.unit);
  const change = (cur: number, prev: number, fmt: (v: number) => string) => {
    const d = changeDelta(cur, prev, fmt, before, true);
    return `${d.text} ${d.note}`;
  };
  const ringAt = verdict === "all" ? undefined : outcomes.findIndex((o) => o.id === verdict);

  const points: MetricPoint[] = timeline.buckets.map((b) => {
    const repeats = b.exactUsd + b.normalizedUsd;
    return {
      date: String(b.start),
      shortLabel: axisLabel(b.start, timeline.unit),
      fullLabel: bucketTitle(b.start, timeline.unit),
      parts: [Math.max(0, b.costUsd - repeats - b.nearUsd), repeats, b.nearUsd],
    };
  });

  const stats: { label: string; value: string; note: string; viz: ReactNode }[] = [
    {
      label: "Hit rate",
      value: pct(hits, totals.eligible),
      note: `${int(exact.hits)} exact, ${int(normalized.hits)} same words`,
      viz: <DotCount total={48} filled={totals.eligible > 0 ? (48 * hits) / totals.eligible : 0} />,
    },
    {
      label: "Time saved",
      value: fmtDuration(savedMs),
      note: change(savedMs, data.previous.savedMs, fmtDuration),
      viz: <MicroBars values={timeline.buckets.map((b) => b.exactUsd + b.normalizedUsd)} />,
    },
    {
      label: "Spend",
      value: usd(totals.costUsd),
      note: change(totals.costUsd, data.previous.costUsd, usd),
      viz: <MicroBars values={timeline.buckets.map((b) => b.costUsd)} marked={timeline.buckets.map((b) => b.exactUsd + b.normalizedUsd)} />,
    },
    {
      label: "Requests",
      value: int(totals.requests),
      note: `${pct(totals.eligible, totals.requests)} could be cached`,
      viz: (
        <MicroSplit
          parts={[
            { value: totals.eligible, tone: "bg-ink/80" },
            { value: totals.requests - totals.eligible, tone: "bg-tick" },
          ]}
        />
      ),
    },
  ];

  return (
    <div className="space-y-5 sm:space-y-6">
      <Panel aria-label="What a cache would have done" className="lg:grid-cols-[minmax(0,1fr)_23rem]">
        <Cell>
          <header>
            <p className="text-[14px] text-muted">What a cache would have done</p>
            <h1 className="mt-1.5 text-[clamp(2.25rem,5vw,3.75rem)] font-semibold leading-none tracking-[-0.05em] text-balance">
              {hits > 0 ? (
                <>
                  <span className="text-accent">{usd(saved)}</span> paid again
                </>
              ) : (
                "Nothing to reuse yet"
              )}
            </h1>
            <p className="mt-3 max-w-[62ch] text-[16px] text-pretty text-muted">
              {hits > 0
                ? `A cache would have answered ${int(hits)} of ${plural(totals.eligible, ["cacheable request", "cacheable requests"])} in ${within} without calling the provider.${totals.unpricedRequests > 0 ? ` ${plural(totals.unpricedRequests, ["request", "requests"])} had no price and are left out.` : ""}`
                : `${plural(totals.requests, ["request", "requests"])} went through in ${within} and none repeated an earlier one.${nearRepeats.hits > 0 ? ` ${plural(nearRepeats.hits, ["came", "came"])} close.` : ""}`}
            </p>
          </header>
          <MetricCard
            label="Through the proxy"
            segments={["New", "Repeats", "Near repeats"]}
            data={points}
            events={[]}
            singlePeriod
            precision="auto"
            periodLabel={label}
            className="mt-8 rounded-none border-0 bg-transparent p-0"
            chartClassName="mt-7 h-48"
          />
        </Cell>
        <div className="bg-card p-5 sm:p-7">
          <SpendingRing
            label="Requests by outcome, which filters the list below"
            categories={outcomes}
            format={int}
            value={ringAt}
            onSelect={(i) => outcomes[i] && setVerdict(outcomes[i].id)}
          />
        </div>
        <ul className="grid grid-cols-2 gap-px lg:col-span-full lg:grid-cols-4">
          {stats.map((s) => (
            <li key={s.label} className="flex min-w-0 flex-col bg-card p-5">
              <span className="text-[14px] text-muted">{s.label}</span>
              <span className="mt-2 text-[28px] font-semibold leading-none tracking-[-0.045em] sm:text-[30px]">{s.value}</span>
              <span className="mt-2 text-[13.5px] leading-snug text-pretty text-muted">{s.note}</span>
              <span className="mt-auto block pt-4">{s.viz}</span>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel id="requests" aria-label="Requests" className="lg:grid-cols-[minmax(0,1fr)_23rem]">
        <Ledger
          data={data}
          verdict={verdict}
          onVerdict={setVerdict}
          model={model}
          reason={reason}
          onClear={() => {
            setModel(null);
            setReason(null);
          }}
        />
        <Breakdown data={data} model={model} reason={reason} onModel={setModel} onReason={setReason} />
      </Panel>
    </div>
  );
}

function Breakdown({
  data,
  model,
  reason,
  onModel,
  onReason,
}: {
  data: DashboardData;
  model: string | null;
  reason: string | null;
  onModel: (next: string | null) => void;
  onReason: (next: string | null) => void;
}) {
  const { byModel, ineligible } = data.report;
  const widest = Math.max(1e-6, ...byModel.map((m) => m.costUsd));
  return (
    <Cell title="Models" note="Pick one to filter the list." className="max-lg:order-first">
      <BarRows
        label="Models"
        initial={5}
        rows={byModel.map((m) => ({
          key: `${m.provider}-${m.model}`,
          label: modelLabel(m.model),
          sub: plural(m.requests, ["request", "requests"]),
          value: usd(m.costUsd),
          pct: (100 * m.costUsd) / widest,
          pressed: model === m.model,
          onClick: () => onModel(model === m.model ? null : m.model),
        }))}
      />
      {ineligible.length > 0 && (
        <>
          <h3 className="mt-9 mb-2 text-[17px] font-semibold tracking-[-0.025em]">Why some can&apos;t be cached</h3>
          <BarRows
            label="Reasons"
            initial={5}
            rows={ineligible.map((r) => ({
              key: r.reason,
              label: SHADOW_REASONS[r.reason] ?? r.reason,
              value: int(r.count),
              pct: (100 * r.count) / Math.max(1, ineligible[0].count),
              pressed: reason === r.reason,
              onClick: () => onReason(reason === r.reason ? null : r.reason),
            }))}
          />
        </>
      )}
    </Cell>
  );
}

// ---- ledger --------------------------------------------------------------------------------------------------------

type Verdict = "all" | Outcome;
const VERDICTS: readonly { id: Verdict; label: string }[] = [
  { id: "all", label: "All" },
  { id: "exact", label: "Exact" },
  { id: "normalized", label: "Same words" },
  { id: "near", label: "Near" },
  { id: "miss", label: "New" },
  { id: "ineligible", label: "Not cacheable" },
];
const PAGE = 12;

const preview = (r: RecentRequest) =>
  r.question ?? (r.reason ? (SHADOW_REASONS[r.reason] ?? r.reason) : "Text not stored");

function Ledger({
  data,
  verdict,
  onVerdict,
  model,
  reason,
  onClear,
}: {
  data: DashboardData;
  verdict: Verdict;
  onVerdict: (next: Verdict) => void;
  model: string | null;
  reason: string | null;
  onClear: () => void;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [openKey, setOpenKey] = useState<string | null>(null);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.recent
      .map((r, i) => ({ r, key: `${r.ts}-${r.model}-${r.latencyMs}-${data.recent.length - i}` }))
      .filter(
        ({ r }) =>
          (verdict === "all" || r.outcome === verdict) &&
          (!model || r.model === model) &&
          (!reason || r.reason === reason) &&
          (!q || [r.model, r.provider, r.question, r.reason, OUTCOME[r.outcome].label].some((v) => v?.toLowerCase().includes(q)))
      );
  }, [data.recent, verdict, query, model, reason]);

  const shown = rows.slice(0, limit);
  const index = rows.findIndex((x) => x.key === openKey);
  const open = rows[index]?.r;
  const filter = model ? modelLabel(model) : reason ? (SHADOW_REASONS[reason] ?? reason) : null;

  return (
    <Cell title="Requests">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
        <Choice label="Verdict" options={VERDICTS} value={verdict} onChange={onVerdict} className="hidden md:flex" />
        <div className="flex w-full items-center gap-2 md:w-auto">
          <Select label="Verdict" options={VERDICTS} value={verdict} onChange={onVerdict} className="md:hidden" />
          <label className="relative flex min-w-0 flex-1 items-center md:w-56">
            <span className="sr-only">Search requests</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 size-4 text-muted" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search"
              className="h-10 w-full min-w-0 rounded-full bg-wash pr-4 pl-10 text-[14.5px] placeholder:text-faint"
            />
          </label>
        </div>
      </div>
      {filter && (
        <p className="mb-4 text-[14.5px] text-muted">
          Only <span className="text-ink">{filter}</span>.{" "}
          <button type="button" onClick={onClear} className="cursor-pointer text-ink underline decoration-rule underline-offset-4 hover:decoration-ink">
            Show all
          </button>
        </p>
      )}
      {rows.length === 0 ? (
        <Note>No requests match.</Note>
      ) : (
        <ul>
          {shown.map(({ r, key }) => (
            <li key={key} className="border-t border-rule">
              <button
                type="button"
                onClick={() => setOpenKey(key)}
                className="grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 py-3.5 text-left -outline-offset-2 transition-colors hover:bg-wash md:grid-cols-[minmax(0,1fr)_7rem_8rem_4.5rem]"
              >
                <span className="min-w-0">
                  <span className={cn("block truncate", !r.question && "text-muted")}>{preview(r)}</span>
                  <span className="block truncate text-[14px] text-muted">{when(r.ts)}</span>
                </span>
                <span className={cn("hidden text-[14.5px] md:block", isRepeat(r.outcome) ? "text-accent-text" : "text-muted")}>
                  {OUTCOME[r.outcome].label}
                </span>
                <span className="hidden truncate text-[14.5px] text-muted md:block">{modelLabel(r.model)}</span>
                <span className="text-right">
                  <span className="block font-mono text-[13.5px]">{r.costUsd === null ? "No price" : usd(r.costUsd)}</span>
                  <span className={cn("block text-[13px] md:hidden", isRepeat(r.outcome) ? "text-accent-text" : "text-muted")}>
                    {OUTCOME[r.outcome].label}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {rows.length > limit && (
        <button type="button" onClick={() => setLimit((v) => v + PAGE * 2)} className="btn-quiet mt-5 h-10 px-4 text-[14px]">
          Show more
        </button>
      )}

      <Drawer
        open={Boolean(open)}
        onClose={() => setOpenKey(null)}
        label="Request"
        step={{ index, count: rows.length, onStep: (i) => setOpenKey(rows[i]?.key ?? null) }}
      >
        {open && (
          <>
            <DrawerTitle eyebrow={OUTCOME[open.outcome].label} title={OUTCOME[open.outcome].title} />
            <p className="mt-4 leading-relaxed text-pretty text-muted">
              {open.outcome === "ineligible" && open.reason ? `${SHADOW_REASONS[open.reason] ?? open.reason}.` : OUTCOME[open.outcome].detail}
            </p>
            <DrawerPart title="Prompt">
              <p className="rounded-[16px] bg-code-bg px-4 py-3.5 font-mono text-[12.5px] leading-[1.7] whitespace-pre-wrap ring-1 ring-rule [overflow-wrap:anywhere]">
                {open.question ?? "Not stored. The proxy ran with --hashes-only, or this was not a chat request."}
              </p>
            </DrawerPart>
            <DrawerPart title="Details">
              <Facts
                rows={[
                  { label: "Time", value: when(open.ts) },
                  { label: "Provider", value: providerName(open.provider) },
                  { label: "Model", value: open.model ?? "Unknown" },
                  { label: "Cost", value: open.costUsd === null ? "No price" : usd(open.costUsd) },
                  { label: "Took", value: fmtDuration(open.latencyMs) },
                  { label: "Tokens in", value: compact(open.inputTokens) },
                  { label: "Tokens out", value: compact(open.outputTokens) },
                  { label: "Status", value: `${open.status}${open.stream ? ", streamed" : ""}` },
                ]}
              />
            </DrawerPart>
          </>
        )}
      </Drawer>
    </Cell>
  );
}

// ---- nothing logged ------------------------------------------------------------------------------------------------

function NoTraffic({ onOpenOverview, onRefresh }: { onOpenOverview: () => void; onRefresh: () => void }) {
  return (
    <div>
      <PageHead
        title="No API traffic yet"
        body="This view is for apps that call OpenAI or Anthropic directly. Send their calls through a local proxy and it shows which answers a cache could have given you for free. Your coding agents don't need it."
        aside={
          <>
            <CopyButton variant="primary" text={START} label="Copy start command" />
            <button type="button" onClick={onOpenOverview} className="btn-quiet h-11 px-5 text-[15px]">
              Back to agents
            </button>
          </>
        }
      />
      <Panel className="lg:grid-cols-3">
        <div className="ic-dots bg-card px-5 py-10 sm:px-10 sm:py-14 lg:col-span-full">
          <ol aria-label="How a request travels" className="mx-auto flex max-w-4xl flex-col items-center gap-3 sm:flex-row sm:gap-0">
            <Stop icon={AppWindow} title="Your app" note="Any OpenAI or Anthropic SDK" />
            <Wire />
            <Stop icon={Waypoints} title="localhost:8787" note="Writes down what it saw" strong />
            <Wire />
            <Stop icon={Cloud} title="The provider" note="Gets the request unchanged" />
          </ol>
        </div>
        <Cell title="Start the proxy" note="Leave it running in a terminal.">
          <Snippet title="Terminal" text={START} />
        </Cell>
        <Cell title="Point your app at it" note="No code changes, only two variables.">
          <Snippet title="Environment" text={ENV} />
        </Cell>
        <div className="flex items-center justify-center bg-card px-5 py-9">
          <StackedEmptyState
            icon={Inbox}
            title="Requests land here"
            description="Make one call from your app, then look again."
            actions={
              <button type="button" onClick={onRefresh} className="btn-quiet h-10 px-4 text-[14px]">
                Check again
              </button>
            }
          />
        </div>
      </Panel>
    </div>
  );
}

function Stop({ icon: Icon, title, note, strong = false }: { icon: LucideIcon; title: string; note: string; strong?: boolean }) {
  return (
    <li className="flex w-52 shrink-0 flex-col items-center text-center">
      <span
        className={cn(
          "flex size-16 items-center justify-center rounded-[20px]",
          strong ? "bg-ink text-paper" : "bg-deck ring-1 ring-ink/12"
        )}
      >
        <Icon aria-hidden="true" className="size-6" strokeWidth={1.75} />
      </span>
      <span className="mt-3.5 text-[16px] font-semibold tracking-[-0.02em]">{title}</span>
      <span className="text-[14px] text-muted">{note}</span>
    </li>
  );
}

/** Requests on their way. Runs down the page on a phone, where the stops are stacked. */
function Wire() {
  return (
    <li aria-hidden="true" className="relative h-9 w-px shrink-0 overflow-hidden bg-tick sm:-mt-12 sm:h-px sm:w-auto sm:flex-1">
      <span className="ic-wire absolute bg-ink" />
    </li>
  );
}

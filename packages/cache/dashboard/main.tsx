import { RefreshCw, Search, Share } from "lucide-react";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import ActionSearchBar, { type CommandItem } from "@/components/kokonutui/action-search-bar";
import SwitchButton from "@/components/kokonutui/switch-button";
import { cn } from "@/lib/utils";
import type { RangeKey } from "../src/dashboard-data";
import type { UsageData } from "../src/usage";
import { DiagnosticsView } from "./diagnostics";
import {
  activeAgentFor,
  AGENT_STORAGE_KEY,
  type AgentFilter,
  clockFmt,
  countOnce,
  type DiagCategory,
  type FindingTarget,
  findingTitle,
  noUsage,
  PAGE_META,
  PAGE_STORAGE_KEY,
  type PageKey,
  plural,
  RANGE_META,
  RANGE_STORAGE_KEY,
  rankFindings,
  readRoute,
  routeSearch,
  safeGetStorage,
  safeSetStorage,
  syncRoute,
  THEME_STORAGE_KEY,
  TOOL_META,
  type Unit,
  UNIT_STORAGE_KEY,
  VALID_PAGES,
  VALID_RANGES,
} from "./model";
import { NoLogs, OverviewView } from "./overview";
import { ShareView } from "./share";
import { Choice, Drawer, DrawerPart, DrawerTitle, HeroSkeleton, Logo, Select } from "./ui";
import { MeasureContext, measureOf } from "./unit";
import { WorkspaceView } from "./workspace";

const POLL_MS = 10_000;

type Theme = "dark" | "light";

function readInitialTheme(): Theme {
  const attr = document.documentElement.dataset.theme;
  if (attr === "light" || attr === "dark") return attr;
  return safeGetStorage(THEME_STORAGE_KEY) === "light" ? "light" : "dark";
}

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.classList.toggle("dark", theme === "dark");
  root.classList.toggle("light", theme === "light");
  root.style.colorScheme = theme;
  safeSetStorage(THEME_STORAGE_KEY, theme);
}

const host = (id: string) => document.getElementById(id);

/** Tokens unless the reader last picked dollars. */
const readInitialUnit = (): Unit => (safeGetStorage(UNIT_STORAGE_KEY) === "usd" ? "usd" : "tokens");

const UNIT_OPTIONS: { id: Unit; label: string }[] = [
  { id: "tokens", label: "Tokens" },
  { id: "usd", label: "API $" },
];

function DashboardApp() {
  const [initial] = useState(readRoute);
  const [page, setPage] = useState<PageKey>(initial.page);
  const [range, setRange] = useState<RangeKey>(initial.range);
  const [requestedAgent, setRequestedAgent] = useState<AgentFilter>(initial.agent);
  const [diagCategory, setDiagCategory] = useState<DiagCategory>("cache");
  const [findingId, setFindingId] = useState<string | null>(null);
  const [scrollTarget, setScrollTarget] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(readInitialTheme);
  const [unit, setUnit] = useState<Unit>(readInitialUnit);
  const measure = measureOf(unit);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sheet, setSheet] = useState<"method" | "health" | "share" | null>(null);

  const [usageData, setUsageData] = useState<UsageData>(() => noUsage(initial.range));
  const [usageKnown, setUsageKnown] = useState(false);
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState(false);
  const [lastSyncTs, setLastSyncTs] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    syncRoute({ page, range, agent: requestedAgent });
    safeSetStorage(PAGE_STORAGE_KEY, page);
    safeSetStorage(RANGE_STORAGE_KEY, range);
    safeSetStorage(AGENT_STORAGE_KEY, requestedAgent);
    document.title = `${PAGE_META[page].navLabel} · Inferencache`;
  }, [page, range, requestedAgent]);

  useEffect(() => {
    const onPop = () => {
      const route = readRoute();
      setPage(route.page);
      setRange(route.range);
      setRequestedAgent(route.agent);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => applyTheme(theme), [theme]);
  useEffect(() => safeSetStorage(UNIT_STORAGE_KEY, unit), [unit]);

  useEffect(() => {
    const shell = host("ic-topbar-shell");
    const onScroll = () => shell?.toggleAttribute("data-scrolled", window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === "Escape") {
        setPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const load = useCallback(
    async (opts?: { background?: boolean }) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      if (!opts?.background) setLoading(true);
      try {
        const res = await fetch(`/_inferencache/usage?range=${range}&page=1`, {
          cache: "no-store",
          signal: ctrl.signal,
        });
        if (res.status === 401) {
          const next = encodeURIComponent(`${location.pathname}${location.search}`);
          location.replace(new URL(`/dashboard/login?next=${next}`, location.origin).toString());
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json: unknown = await res.json();
        if (ctrl.signal.aborted) return;
        setUsageData(json as UsageData);
        setUsageKnown(true);
        setOffline(false);
        setLastSyncTs(Date.now());
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        setOffline(true);
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    },
    [range]
  );

  useEffect(() => {
    void load();
    return () => abortRef.current?.abort();
  }, [load]);

  // Every ten seconds while the tab is in view, and once when it comes back.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void load({ background: true });
    };
    document.addEventListener("visibilitychange", refresh);
    const id = window.setInterval(refresh, POLL_MS);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(id);
    };
  }, [load]);

  const known = usageKnown;

  // A jump lands on its section once the view it lives on is drawn.
  useEffect(() => {
    if (!scrollTarget || !known) return;
    const raf = requestAnimationFrame(() => {
      host(scrollTarget)?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
      setScrollTarget(null);
    });
    return () => cancelAnimationFrame(raf);
  }, [scrollTarget, known, page, diagCategory]);

  const agent = useMemo(() => activeAgentFor(usageData, requestedAgent, usageKnown), [usageData, requestedAgent, usageKnown]);
  const foundTools = useMemo(() => usageData.tools.filter((t) => t.found), [usageData.tools]);

  const goTo = useCallback((next: PageKey) => {
    setPage(next);
    setFindingId(null);
    window.scrollTo({ top: 0 });
  }, []);

  const jump = useCallback((target: FindingTarget) => {
    setFindingId(null);
    setPage(target.page);
    if (target.category) setDiagCategory(target.category);
    if (target.sectionId) setScrollTarget(target.sectionId);
    else window.scrollTo({ top: 0 });
  }, []);

  const followNav = (e: MouseEvent<HTMLAnchorElement>, next: PageKey) => {
    // Opening in a new tab or window stays the browser's job.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    goTo(next);
  };

  const agentOptions = useMemo(
    () => [
      { id: "all" as AgentFilter, label: "All agents" },
      ...foundTools.map((t) => ({
        id: t.tool as AgentFilter,
        label: TOOL_META[t.tool].name,
      })),
    ],
    [foundTools]
  );

  const commands = useMemo<CommandItem[]>(
    () => [
      ...VALID_PAGES.map((k) => ({
        id: `page:${k}`,
        label: PAGE_META[k].navLabel,
        group: "Go to",
        keywords: PAGE_META[k].keywords,
      })),
      ...rankFindings(countOnce(usageData, unit))
        .slice(0, 6)
        .map((f) => ({
          id: `finding:${f.id}`,
          label: findingTitle(f),
          group: "Findings",
          keywords: [f.tool, f.figure, f.kind],
        })),
      ...VALID_RANGES.map((r) => ({
        id: `range:${r}`,
        label: RANGE_META[r].label,
        group: "Time",
        keywords: [r, "range", "window"],
      })),
      ...(foundTools.length >= 2
        ? agentOptions.map((o) => ({
            id: `agent:${o.id}`,
            label: o.label,
            group: "Agent",
            keywords: ["filter", "agent"],
          }))
        : []),
      {
        id: "action:theme",
        label: theme === "dark" ? "Use light mode" : "Use dark mode",
        group: "Page",
        keywords: ["theme"],
      },
      {
        id: "action:unit",
        label: unit === "tokens" ? "Show API dollars" : "Show tokens",
        group: "Page",
        keywords: ["tokens", "dollars", "usd", "price", "cost", "unit"],
      },
      ...(foundTools.length > 0
        ? [{ id: "action:share", label: "Share your numbers", group: "Page", keywords: ["image", "post", "x", "twitter", "png", "card"] }]
        : []),
      {
        id: "action:refresh",
        label: "Refresh",
        group: "Page",
        keywords: ["reload", "sync"],
      },
    ],
    [usageData, foundTools.length, agentOptions, theme, unit]
  );

  const runCommand = useCallback(
    (item: CommandItem) => {
      const [kind, id] = [item.id.slice(0, item.id.indexOf(":")), item.id.slice(item.id.indexOf(":") + 1)];
      setPaletteOpen(false);
      if (kind === "page") goTo(id as PageKey);
      else if (kind === "range") setRange(id as RangeKey);
      else if (kind === "agent") setRequestedAgent(id as AgentFilter);
      else if (kind === "finding") {
        goTo("overview");
        setFindingId(id);
      } else if (id === "theme") setTheme((t) => (t === "dark" ? "light" : "dark"));
      else if (id === "unit") setUnit((u) => (u === "tokens" ? "usd" : "tokens"));
      else if (id === "share") setSheet("share");
      else if (id === "refresh") void load();
    },
    [goTo, load]
  );

  const navLinks = (mobile: boolean): ReactNode =>
    VALID_PAGES.map((k) => {
      const active = page === k;
      return (
        <a
          key={k}
          href={routeSearch({ page: k, range, agent: requestedAgent })}
          aria-current={active ? "page" : undefined}
          onClick={(e) => followNav(e, k)}
          className={cn(
            "shrink-0 whitespace-nowrap rounded-full text-[14px] transition-colors duration-150",
            mobile ? "px-3 py-2" : "px-3.5 py-1.5",
            active ? "bg-wash font-medium text-ink" : "text-muted hover:text-ink"
          )}
        >
          {mobile ? PAGE_META[k].shortLabel : PAGE_META[k].navLabel}
        </a>
      );
    });

  const iconButton =
    "inline-flex size-9 cursor-pointer items-center justify-center rounded-full text-muted transition-colors hover:bg-wash hover:text-ink";

  const topbar = (
    <>
      <a
        href={routeSearch({ page: "overview", range, agent: requestedAgent })}
        onClick={(e) => followNav(e, "overview")}
        aria-label="Inferencache overview"
        className="flex shrink-0 rounded-md"
      >
        <Logo />
      </a>
      <nav aria-label="Dashboard" className="hidden items-center gap-0.5 md:flex">
        {navLinks(false)}
      </nav>
      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          aria-label="Search and jump"
          title="Search and jump (⌘K)"
          className={iconButton}
        >
          <Search aria-hidden="true" className="size-4" />
        </button>
        {foundTools.length > 0 && (
          <button type="button" onClick={() => setSheet("share")} aria-label="Share your numbers" title="Share your numbers" className={iconButton}>
            <Share aria-hidden="true" className="size-4" />
          </button>
        )}
        <SwitchButton
          showLabel={false}
          theme={theme}
          onThemeChange={(next) => {
            // Applied here as well as in the effect: the reveal takes its picture of the page right after this returns.
            applyTheme(next);
            setTheme(next);
          }}
          className="rounded-full"
        />
      </div>
    </>
  );

  const health = usageData.parseHealth;
  const filesRead = health?.filesScanned ?? usageData.tools.reduce((a, t) => a + t.files, 0);
  const topbarHost = host("topbar-root");
  const mobileNavHost = host("mobile-nav-root");
  const footLink = "cursor-pointer text-muted transition-colors hover:text-ink";

  let view: ReactNode;
  if (!known) {
    view = offline ? (
      <Unreachable onRetry={() => void load()} />
    ) : (
      <HeroSkeleton label="Reading your agent logs" />
    );
  } else if (foundTools.length === 0) {
    view = <NoLogs data={usageData} />;
  } else if (page === "overview") {
    view = (
      <OverviewView
        data={usageData}
        agent={agent}
        findingId={findingId}
        onFinding={setFindingId}
        onAgentChange={setRequestedAgent}
        onRangeChange={setRange}
        onJump={jump}
      />
    );
  } else if (page === "diagnostics") {
    view = <DiagnosticsView data={usageData} agent={agent} category={diagCategory} onCategoryChange={setDiagCategory} onJump={jump} />;
  } else {
    view = <WorkspaceView data={usageData} agent={agent} onJump={jump} />;
  }

  // Nothing to filter until something is logged.
  const showFilters = !usageKnown || foundTools.length > 0;

  return (
    <>
      {topbarHost && createPortal(topbar, topbarHost)}
      {mobileNavHost &&
        createPortal(
          <nav aria-label="Dashboard" className="-mx-3 flex gap-0.5 overflow-x-auto pb-2 [scrollbar-width:none]">
            {navLinks(true)}
          </nav>,
          mobileNavHost
        )}

      {showFilters && (
        <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {foundTools.length >= 2 ? (
            <>
              <Choice label="Agent" options={agentOptions} value={agent} onChange={setRequestedAgent} className="hidden sm:flex" />
              <Select label="Agent" options={agentOptions} value={agent} onChange={setRequestedAgent} className="sm:hidden" />
            </>
          ) : (
            <span />
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Choice label="Count in" options={UNIT_OPTIONS} value={unit} onChange={setUnit} />
            <div className="flex items-center gap-1">
              <Choice
                label="Time range"
                options={VALID_RANGES.map((r) => ({
                  id: r,
                  label: RANGE_META[r].short,
                }))}
                value={range}
                onChange={setRange}
              />
              <button
                type="button"
                onClick={() => void load()}
                disabled={loading}
                aria-label="Refresh"
                className={cn(iconButton, "hidden sm:inline-flex")}
              >
                <RefreshCw aria-hidden="true" className={cn("size-3.5", loading && "animate-spin")} />
              </button>
            </div>
          </div>
        </div>
      )}

      {offline && known && (
        <p role="status" className="mt-4 flex flex-wrap items-center justify-between gap-3 border-y border-rule py-3 text-[14.5px]">
          <span>
            <span className="text-accent-text">Not connected.</span> These are the last numbers read. Is the dashboard command still
            running?
          </span>
          <button type="button" onClick={() => void load()} className="btn-quiet h-9 px-3.5 text-[14px]">
            Try again
          </button>
        </p>
      )}

      <div aria-busy={loading} className={cn("pt-5 transition-opacity duration-200 sm:pt-6", loading && known && "opacity-55")}>
        <MeasureContext.Provider value={measure}>{view}</MeasureContext.Provider>
      </div>

      <footer className="mt-12 flex flex-wrap items-baseline justify-between gap-x-8 gap-y-4 border-t border-rule pt-6 text-[14px] text-muted sm:mt-16">
        <p>
          {filesRead > 0
              ? `Read from ${plural(filesRead, ["log file", "log files"])} on this machine.`
              : "Nothing leaves this machine."}
          {lastSyncTs ? ` Updated ${clockFmt.format(lastSyncTs)}.` : ""}
        </p>
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
          {health?.status === "warn" && (
            <button type="button" onClick={() => setSheet("health")} className={footLink}>
              {plural(Math.max(1, health.warnings.length), ["log warning", "log warnings"])}
            </button>
          )}
          <button type="button" onClick={() => setSheet("method")} className={footLink}>
            How it&apos;s measured
          </button>
          <a
            href={`/_inferencache/usage?range=${range}`}
            download={`inferencache-${page}-${range}.json`}
            className={footLink}
          >
            Export JSON
          </a>
        </div>
      </footer>

      <Drawer open={sheet === "share"} onClose={() => setSheet(null)} label="Share">
        {sheet === "share" && <ShareView data={usageData} agent={agent} />}
      </Drawer>
      <Drawer open={sheet === "method"} onClose={() => setSheet(null)} label="How it's measured">
        <UsageMethod />
      </Drawer>
      <Drawer open={sheet === "health"} onClose={() => setSheet(null)} label="Log health">
        <DrawerTitle title="Some log lines could not be fully counted" />
        <ul className="mt-6 border-b border-rule">
          {(health?.warnings ?? []).map((w) => (
            <li key={w} className="border-t border-rule py-3.5 text-muted">
              {w}
            </li>
          ))}
        </ul>
        <p className="mt-6 text-muted">Totals leave these out, so the real figures are the same or higher.</p>
      </Drawer>

      {paletteOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Search and jump"
          className="fixed inset-0 z-50 flex items-start justify-center bg-(--scrim) px-5 pt-[14vh]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPaletteOpen(false);
          }}
        >
          <ActionSearchBar
            items={commands}
            defaultOpen
            placeholder="Find a view, finding or filter"
            onSelect={runCommand}
            className="w-full max-w-lg"
          />
        </div>
      )}
    </>
  );
}

function Unreachable({ onRetry }: { onRetry: () => void }) {
  return (
    <div>
      <h1 className="text-[clamp(2.75rem,6.6vw,4.9rem)] font-semibold leading-[0.97] tracking-[-0.05em]">Not connected.</h1>
      <p className="mt-6 max-w-[54ch] text-[16.5px] leading-relaxed text-muted">
        The local server did not answer. Check that the dashboard command is still running in your terminal, then try again.
      </p>
      <button type="button" onClick={onRetry} className="btn-primary mt-7 h-11 px-5 text-[15px]">
        Try again
      </button>
    </div>
  );
}

function UsageMethod() {
  return (
    <div className="leading-relaxed text-muted">
      <DrawerTitle title="Everything here comes from logs your agents already write" />
      <DrawerPart title="Tokens">
        <p>
          Every figure starts as tokens: each turn&apos;s input, output, cache reads and cache writes, as the agent logged them. On a
          subscription, tokens are what you spend, so they are shown by default.
        </p>
      </DrawerPart>
      <DrawerPart title="API dollars">
        <p>
          Switch to API $ to see the same tokens at each model&apos;s API list price, so a token count can be read as money. On a flat
          subscription that is what the work would have cost on the API, not what you were billed, and list prices change.
        </p>
      </DrawerPart>
      <DrawerPart title="Cache breaks">
        <p>
          A break is a turn whose context was warm (20k tokens or more, at least half of it cached) and then lost most of that cache,
          without you running <code className="font-mono text-[13px] text-ink">/compact</code> or{" "}
          <code className="font-mono text-[13px] text-ink">/clear</code>. In tokens it counts the context sent again at full price; in
          dollars, the difference between the cached and the full price of it.
        </p>
      </DrawerPart>
      <DrawerPart title="Error recovery">
        <p>
          Turns that come straight after a failed tool call. In tokens it counts what those turns sent or wrote at full price, leaving
          out cache reads; in dollars, everything they cost. A turn that also broke the cache is counted once.
        </p>
      </DrawerPart>
      <DrawerPart title="Waiting">
        <p>Time spent on the model and on tools. Gaps of more than five minutes are treated as you being away, and left out.</p>
      </DrawerPart>
      <DrawerPart title="Where it reads">
        <p>
          <code className="font-mono text-[13px] text-ink">~/.claude/projects</code> (plus plan tier fields in{" "}
          <code className="font-mono text-[13px] text-ink">~/.claude.json</code>
          ), <code className="font-mono text-[13px] text-ink">~/.codex/sessions</code> and{" "}
          <code className="font-mono text-[13px] text-ink">~/.codex/archived_sessions</code>, and{" "}
          <code className="font-mono text-[13px] text-ink">~/.gemini/antigravity/brain</code>, read-only. Nothing is sent anywhere.
        </p>
        <p>
          Session titles are the names your agents gave them, or the start of the first message. They stay on this page and are left out
          of the JSON export.
        </p>
      </DrawerPart>
    </div>
  );
}

const mount = host("dashboard-root");
if (mount) createRoot(mount).render(<DashboardApp />);

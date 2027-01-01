"use client";

import { Check } from "@phosphor-icons/react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { trackCopy } from "@/lib/analytics";
import { copyTextToClipboard } from "./CopyCommandPill";
import { SegmentedControl, type SegOption } from "./ui/InferencacheUI";

interface DiagnosticCase {
  id: string;
  shortTitle: string;
  title: string;
  figure: string;
  meta: string;
  summary: string;
  meterLabel: string;
  meterValue: string;
  primaryPct: number;
  meterBreakdown: string;
  fix: string;
  command: string;
  commandPrefix: "$" | ">";
  kv: readonly [string, string][];
}

const CASES: readonly DiagnosticCase[] = [
  {
    id: "idle-cliff",
    shortTitle: "Idle cliff",
    title: "The 5-minute idle cliff",
    figure: "+$91.02",
    meta: "Warm-to-cold prefix drops (>=5m idle TTL)",
    summary:
      "Overall cache hit rates look healthy at 98% while hiding $2-$6 cold rewrites after pauses. In Claude Code, 63 of 64 breaks (+$91.02) happened after >=5m idle gaps; in Antigravity, breaks split evenly between idle drops ($12.75) and active misses ($13.11).",
    meterLabel: "Claude Code break causes (64 total, +$97.48)",
    meterValue: "98.4% idle >=5m",
    primaryPct: 98.4,
    meterBreakdown: "63 idle >=5m ($91.02), 1 active miss ($6.45)",
    fix: "Keep quick follow-ups inside the 5-minute window, or start fresh after long breaks on 300k+ threads instead of paying to rewrite cold history.",
    command: "/clear",
    commandPrefix: ">",
    kv: [
      ["Affected sessions", "41 of 104"],
      ["Idle TTL breaks", "63 (98.4%)"],
      ["Active misses", "1 (1.6%)"],
      ["Median / p90 gap", "6h 04m / 22h 18m"],
      ["Local log path", "~/.claude/projects"],
    ],
  },
  {
    id: "schema-tax",
    shortTitle: "MCP tax",
    title: "Unused MCP & tool schema tax",
    figure: "67% idle",
    meta: "Turn-1 context overhead (44.3 declared tools/sess)",
    summary:
      "Declared MCP tool definitions ride inside every turn's prompt prefix whether called or not. Sessions averaged 44.3 declared tools (~22k estimated tokens/turn at ~4 chars/token), and 67% were never invoked once across 104 sessions.",
    meterLabel: "Declared tool utilization per session",
    meterValue: "67% never called",
    primaryPct: 67,
    meterBreakdown: "67% never invoked, 33% called at least once",
    fix: "Inspect connected MCP servers and disable project tools you rarely invoke so their schemas drop off Turn 1.",
    command: "/mcp",
    commandPrefix: ">",
    kv: [
      ["Declared tools/sess", "44.3 average"],
      ["Never invoked", "67% of schemas"],
      ["Est. overhead", "~22k tok/turn"],
      ["Top unused server", "ios-simulator (0 calls)"],
      ["Antigravity Turn-1", "21.5k median"],
    ],
  },
  {
    id: "media-jumbo",
    shortTitle: "Payload bloat",
    title: "Screenshots & whole-file jumbo reads",
    figure: "69.7 MB",
    meta: "Payload & media bloat across 12,851 tool calls",
    summary:
      "79% of serialized tool bytes came from 962 outputs over 16 KB, led by unpaged Read calls (34.2 MB), browser snapshots (19.8 MB), and Bash output (8.9 MB). Bounded downstream re-read amplification (915M tokens) caps lookahead at the next compaction or reset.",
    meterLabel: "Share of 88.5 MB total tool payload bytes",
    meterValue: "78.8% from 962 jumbos",
    primaryPct: 78.8,
    meterBreakdown: "962 jumbos >=16 KB (69.7 MB), 11,889 normal (18.8 MB)",
    fix: "Pass line ranges on file reads, pipe verbose shell output through tail, and compact right after multi-screenshot browser runs.",
    command: "npx @inferencache/cache usage --range 30d",
    commandPrefix: "$",
    kv: [
      ["Serialized bytes", "88.5 MB"],
      ["Jumbos >=16 KB", "962 (69.7 MB)"],
      ["Bounded re-read", "915M tokens"],
      ["Whole-file reads", "63% unpaged"],
      ["Media images", "328 screenshots"],
    ],
  },
  {
    id: "wait-friction-routing",
    shortTitle: "Wait & routing",
    title: "Wait time, retry loops & flagship subagents",
    figure: "19h 57m",
    meta: "Latency, tool errors & routing across 161 sessions",
    summary:
      "Logged 15h 32m waiting in Claude Code plus 4h 25m in Antigravity (filtering >5m user pauses), alongside 365 tool errors ($25.65 recovery across 6 retry streaks) and 21 of 31 Antigravity subagents inheriting a flagship model instead of Flash.",
    meterLabel: "Wall-clock wait split (19h 57m total)",
    meterValue: "52.1% tool wait",
    primaryPct: 52.1,
    meterBreakdown: "10h 24m tool stream & exec, 9h 33m model thinking",
    fix: "Route read-only research and browser subagents to Flash or Sonnet, and record recurring shell quirks in CLAUDE.md or AGENTS.md.",
    command: "npx @inferencache/cache dashboard --antigravity-plan-usd 20",
    commandPrefix: "$",
    kv: [
      ["Subagents spawned", "31 total"],
      ["Inherited flagship", "21 (68%)"],
      ["Antigravity wait", "4h 25m"],
      ["Error recovery", "$25.65 (365 errors)"],
      ["Retry streaks", "6 streaks"],
    ],
  },
];

const CASE_OPTIONS: readonly SegOption<string>[] = CASES.map((c) => ({
  id: c.id,
  label: c.shortTitle,
}));

export function LocalDiagnosticsPanel() {
  const [selectedId, setSelectedId] = useState<string>(CASES[0].id);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const active = CASES.find((c) => c.id === selectedId) ?? CASES[0];

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    const ok = await copyTextToClipboard(active.command);
    if (!ok) return;
    trackCopy(active.command, "docs-diagnostics");
    setCopiedCmd(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedCmd(false), 1600);
  }

  return (
    <div>
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          options={CASE_OPTIONS}
          value={active.id}
          onChange={(id) => {
            setSelectedId(id);
            setCopiedCmd(false);
          }}
          ariaLabel="Select local agent diagnostic finding"
          size="sm"
          idPrefix="diagnostics-case"
        />
        <span className="font-mono text-[11.5px] tabular-nums text-ink-3">
          {active.figure} · 161 sessions
        </span>
      </div>

      <div
        key={active.id}
        id={`diagnostics-case-panel-${active.id}`}
        role="tabpanel"
        aria-labelledby={`diagnostics-case-tab-${active.id}`}
        className="soft-swap ic-panel grid overflow-hidden lg:grid-cols-[1.2fr_0.8fr]"
      >
        <div className="flex min-w-0 flex-col justify-between gap-5 border-b border-line p-4 sm:p-6 lg:border-r lg:border-b-0">
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h3 className="text-[16px] font-semibold tracking-[-0.02em] text-ink">{active.title}</h3>
              <span className="font-mono text-[11.5px] text-ink-3">{active.meta}</span>
            </div>

            <p className="mt-2.5 text-[13.5px] leading-[1.65] text-ink-2">{active.summary}</p>

            <div className="mt-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-[12px]">
                <span className="text-ink-3">{active.meterLabel}</span>
                <span className="font-mono font-medium tabular-nums text-ink">{active.meterValue}</span>
              </div>
              <div className="mt-2 h-[3px] w-full overflow-hidden rounded-full bg-surface-active" aria-hidden="true">
                <div
                  className="h-full w-full origin-left rounded-full bg-ink transition-transform duration-200 ease-out"
                  style={{ transform: `scaleX(${Math.max(active.primaryPct, 3) / 100})` }}
                />
              </div>
              <div className="mt-2 font-mono text-[11px] tabular-nums text-ink-3">{active.meterBreakdown}</div>
            </div>
          </div>

          <div className="border-t border-line pt-4">
            <p className="text-[13px] leading-[1.6] text-ink-2">
              <span className="font-medium text-ink">Next step: </span>
              {active.fix}
            </p>

            <div className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-3">
              <code className="overflow-x-auto font-mono text-[12px] whitespace-nowrap text-ink [scrollbar-width:none]">
                <span className="mr-2 select-none text-accent" aria-hidden="true">
                  {active.commandPrefix}
                </span>
                {active.command}
              </code>
              <button
                type="button"
                onClick={handleCopy}
                aria-live="polite"
                className={`inline-flex min-h-[38px] shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[6px] px-2.5 text-[12px] font-medium transition-colors [@media(pointer:coarse)]:min-h-[44px] ${
                  copiedCmd ? "text-accent" : "text-ink-2 hover:bg-surface-hover hover:text-accent"
                }`}
              >
                {copiedCmd ? (
                  <>
                    <Check className="h-3.5 w-3.5" weight="bold" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <span>Copy</span>
                )}
              </button>
            </div>
          </div>
        </div>

        <div className="flex min-w-0 flex-col justify-between bg-code-bg/70 p-4 sm:p-6">
          <div>
            <div className="text-[12px] font-medium text-ink-3">Measured log evidence</div>
            <div className="mt-3 divide-y divide-line border-t border-b border-line">
              {active.kv.map(([k, v]) => (
                <div key={k} className="flex items-baseline justify-between gap-4 py-2 text-[12.5px]">
                  <span className="text-ink-3">{k}</span>
                  <span className="text-right font-mono tabular-nums text-ink">{v}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 pt-2 text-[12px] text-ink-3">
            <span>API list-price basis from 30d logs.</span>
            <Link
              href="/benchmarks"
              className="font-medium text-ink underline-offset-4 transition-colors hover:text-accent hover:underline"
            >
              Benchmarks
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

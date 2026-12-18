"use client";

import { Activity, Terminal } from "lucide-react";
import Link from "next/link";
import AITerminal from "@/components/kokonutui/ai-terminal";
import SmoothTab, { type SwipeTabItem } from "@/components/kokonutui/smooth-tab";

const DASHBOARD_OUTPUT = `inferencache dashboard (zero-proxy local log reader)
URL:   http://localhost:8788/dashboard

Reading local transcripts from ~/.claude/projects, ~/.gemini/antigravity/brain, and ~/.codex/sessions.
Nothing leaves your machine. Press Ctrl+C to stop.`;

const CLI_OUTPUT = `Inferencache · Local Agent Diagnostics (Last 30 days)
Agent        Sess  Cache Hit  Fresh / Cached  Breaks (+$)  Wait  API-Equiv
Claude Code   104        96%    14.2M / 348M    64 (+$97) 15h32m   $312.40
Codex          51        91%     3.8M /  39M     4 (+$4)   2h10m    $48.90
Antigravity    57        94%     4.1M /  61M    12 (+$26)  4h25m    $51.50
Cache breaks  80 warm->cold (+$127.00) · 75 idle >=5m · 5 active
Context bloat 962 jumbo >=16KB (69.7 MB) · 63% whole-file · ~14k unused MCP/turn
Parse health: ok · 212 files scanned`;

function QuickstartPanel({
  heading,
  badge,
  steps,
  command,
  output,
  cwd,
}: {
  heading: string;
  badge: string;
  steps: readonly string[];
  command: string;
  output: string;
  cwd: string;
}) {
  return (
    <div className="grid gap-6 lg:grid-cols-[0.95fr_1.05fr] lg:items-center lg:gap-8">
      <div className="min-w-0">
        <span className="inline-block rounded-full bg-wash px-3 py-1 font-mono text-[11.5px] text-muted ring-1 ring-rule">
          {badge}
        </span>
        <h3 className="mt-4 text-[20px] font-semibold leading-snug tracking-[-0.025em] text-ink">
          {heading}
        </h3>
        <ol className="mt-4 divide-y divide-rule border-t border-rule text-[14px] text-muted">
          {steps.map((step, i) => (
            <li key={step} className="grid grid-cols-[20px_minmax(0,1fr)] gap-3 py-3 leading-relaxed">
              <span className="font-mono text-[12px] text-faint">{i + 1}</span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <div className="mt-4 flex flex-wrap items-center gap-4 text-[13px]">
          <Link
            href="/docs/cli"
            className="font-medium text-ink underline-offset-4 transition-colors hover:text-accent hover:underline"
          >
            CLI flags
          </Link>
          <Link
            href="/docs/privacy"
            className="font-medium text-muted underline-offset-4 transition-colors hover:text-ink hover:underline"
          >
            Privacy guarantees
          </Link>
        </div>
      </div>

      <div className="min-w-0">
        <AITerminal
          command={command}
          output={output}
          state="output-available"
          exitCode={0}
          cwd={cwd}
          tailLines={8}
          className="max-w-none"
        />
      </div>
    </div>
  );
}

const QUICKSTART_TABS: SwipeTabItem[] = [
  {
    id: "dashboard",
    title: "Dashboard",
    icon: Activity,
    content: (
      <QuickstartPanel
        heading="Launch the local forensics dashboard"
        badge="127.0.0.1:8788 · 0 hooks · 0 proxy"
        steps={[
          "Run straight from npx on Node.js 20+ with zero external runtime dependencies.",
          "Inspect Overview, Diagnostics, and Sessions & Work in your browser on loopback.",
          "Reads ~/.claude, ~/.codex, and ~/.gemini/antigravity transcripts read-only.",
        ]}
        command="npx @inferencache/cache dashboard --open"
        output={DASHBOARD_OUTPUT}
        cwd="~/repo"
      />
    ),
  },
  {
    id: "cli",
    title: "CLI & JSON",
    icon: Terminal,
    content: (
      <QuickstartPanel
        heading="Print a compact shell or JSON audit"
        badge="--compact · --agent · --range · --json"
        steps={[
          "Filter by window (24h, 7d, 30d, 3m) or isolate a single agent with --agent claude.",
          "Spot TTL cache cliffs, unused MCP schemas, and jumbo payloads without leaving your shell.",
          "Export machine-readable forensics including parse-health & schema-drift checks via --json.",
        ]}
        command="npx @inferencache/cache usage --compact --range 30d"
        output={CLI_OUTPUT}
        cwd="~/repo"
      />
    ),
  },
];

export function QuickstartShowcase() {
  return (
    <section id="quickstart" aria-labelledby="quickstart-heading" className="ic-screen lg:flex lg:flex-col lg:justify-center scroll-mt-20 py-16 sm:py-24">
      <div className="mb-10 max-w-2xl sm:mb-12">
        <h2
          id="quickstart-heading"
          className="text-[clamp(1.95rem,4.2vw,3.25rem)] font-semibold leading-[1.02] tracking-[-0.04em] text-balance text-ink"
        >
          Run locally in 30 seconds.
        </h2>
        <p className="mt-3.5 text-[16.5px] leading-relaxed text-muted sm:text-[17.5px]">
          Zero external runtime dependencies and zero agent configuration. Switch between the local web
          UI and the shell CLI.
        </p>
      </div>

      <SmoothTab
        items={QUICKSTART_TABS}
        defaultTabId="dashboard"
        label="Quickstart modes"
        className="max-w-none gap-4"
      />
    </section>
  );
}

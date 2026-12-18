"use client";

import { Check, Copy } from "@phosphor-icons/react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { copyTextToClipboard } from "./CopyCommandPill";
import { SegmentedControl, type SegOption } from "./ui/InferencacheUI";

type SetupTab = "dashboard" | "cli" | "shadow";

interface TabContent {
  id: SetupTab;
  label: string;
  heading: string;
  note: string;
  steps: readonly string[];
  code: string;
}

const TABS: readonly TabContent[] = [
  {
    id: "dashboard",
    label: "Dashboard UI",
    heading: "Open the local coding-agent forensics dashboard",
    note: "Read-only · 0 hooks · 127.0.0.1:8788",
    steps: [
      "Launch the local dashboard on port 8788 and open it directly in your browser.",
      "Reads ~/.claude, ~/.codex, and ~/.gemini/antigravity logs read-only—no hooks or BASE_URL proxy.",
      "Inspect 5m/1h TTL cache breaks, non-cache fresh work, idle MCP schemas, jumbo payloads, and retry spirals.",
    ],
    code: `npx @inferencache/cache dashboard --open`,
  },
  {
    id: "cli",
    label: "Terminal & JSON",
    heading: "Audit Claude Code, Codex, and Antigravity in your shell",
    note: "Compact output, agent filter & JSON",
    steps: [
      "Print a fast terminal audit with --compact, or widen the window with --range 30d.",
      "Scope diagnostics to a single coding agent with --agent claude, codex, or antigravity.",
      "Export machine-readable forensics (including parse-health checks) via --json.",
    ],
    code: `npx @inferencache/cache usage --compact
npx @inferencache/cache usage --range 30d --agent claude
npx @inferencache/cache usage --range 30d --json`,
  },
  {
    id: "shadow",
    label: "Optional: SDK Shadow",
    heading: "Optional loopback HTTP pass-through recorder for SDK apps",
    note: "Direct Anthropic & OpenAI SDKs (:8787)",
    steps: [
      "Only for direct Anthropic or OpenAI SDK apps—coding agents never need or use :8787.",
      "Start the pass-through recorder with --hashes-only so prompt and reply text stay off disk.",
      "Point ANTHROPIC_BASE_URL or OPENAI_BASE_URL at localhost:8787 and inspect repeats with report.",
    ],
    code: `npx @inferencache/cache start --hashes-only

export ANTHROPIC_BASE_URL=http://localhost:8787
export OPENAI_BASE_URL=http://localhost:8787/openai/v1`,
  },
];

const OPTIONS: readonly SegOption<SetupTab>[] = TABS.map((t) => ({ id: t.id, label: t.label }));

export function SetupGuide() {
  const [tab, setTab] = useState<SetupTab>("dashboard");
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const current = TABS.find((t) => t.id === tab) ?? TABS[0];

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    const ok = await copyTextToClipboard(current.code);
    if (!ok) return;
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="ic-panel overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3.5 sm:px-6 sm:py-4">
        <SegmentedControl
          options={OPTIONS}
          value={tab}
          onChange={(id) => {
            setTab(id);
            setCopied(false);
          }}
          ariaLabel="Choose quickstart mode"
          size="sm"
          idPrefix="setup-tab"
        />
        <span className="font-mono text-[11.5px] text-ink-3">{current.note}</span>
      </div>

      <div
        key={current.id}
        id={`setup-tab-panel-${current.id}`}
        role="tabpanel"
        aria-labelledby={`setup-tab-tab-${current.id}`}
        className="soft-swap grid lg:grid-cols-[0.95fr_1.05fr]"
      >
        <div className="min-w-0 border-b border-line p-4 sm:p-6 lg:border-r lg:border-b-0">
          <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-ink">{current.heading}</h3>
          <ol className="mt-4 divide-y divide-line border-t border-line text-[13.5px] text-ink-2">
            {current.steps.map((step, i) => (
              <li key={step} className="grid grid-cols-[18px_minmax(0,1fr)] gap-3 py-2.5 leading-relaxed">
                <span className="font-mono text-[12px] text-ink-3">{i + 1}</span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{step}</span>
              </li>
            ))}
          </ol>
        </div>

        <div className="flex min-w-0 flex-col justify-between bg-code-bg">
          <div>
            <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5 text-[12px] text-ink-3 sm:px-6">
              <span className="font-mono">Terminal · Node &gt;= 22.18</span>
              <button
                type="button"
                onClick={handleCopy}
                aria-live="polite"
                className={`-mr-1.5 inline-flex min-h-[40px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[6px] px-2.5 text-[12px] font-medium transition-colors [@media(pointer:coarse)]:min-h-[44px] ${
                  copied ? "text-accent" : "text-ink-2 hover:bg-surface-hover hover:text-accent"
                }`}
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5" weight="bold" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>
            <pre className="overflow-x-auto px-4 py-4 font-mono text-[12px] leading-[1.7] text-ink sm:px-6 sm:text-[12.5px]">
              <code>{current.code}</code>
            </pre>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-[12px] text-ink-3 sm:px-6">
            <span>Zero runtime dependencies · 100% local.</span>
            <div className="flex items-center gap-4">
              <Link
                href="/docs/cli"
                className="shrink-0 font-medium text-ink underline-offset-4 transition-colors hover:text-accent hover:underline"
              >
                CLI &amp; Docker
              </Link>
              <Link
                href="/docs/privacy"
                className="shrink-0 font-medium text-ink underline-offset-4 transition-colors hover:text-accent hover:underline"
              >
                Privacy
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

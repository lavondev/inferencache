"use client";

import { ArrowUpRight, Lock, Shield } from "lucide-react";
import Link from "next/link";
import AIAgentLanes, { type AgentLane } from "@/components/kokonutui/ai-agent-lanes";

const FORENSIC_LANES: AgentLane[] = [
  {
    id: "lead",
    name: "Lead (Opus)",
    steps: [
      {
        tool: "think",
        label: "Plan refactor with 4 idle MCPs loaded",
        start: 0,
        end: 1.8,
        result: "18.3k Turn-1 baseline",
      },
      {
        tool: "write",
        label: "Apply verified patch",
        start: 7.4,
        end: 10.0,
      },
    ],
  },
  {
    id: "subagent",
    name: "Explore",
    summary: "Inherited Opus for read-only grep",
    steps: [
      {
        tool: "search",
        label: "Grep workspace routes",
        start: 2.0,
        end: 4.1,
        result: "14 matches (flash fits)",
      },
      {
        tool: "read",
        label: "Whole-file read (48 KB)",
        start: 4.1,
        end: 6.4,
        result: "Flagged >=16 KB bloat",
      },
    ],
  },
  {
    id: "cli",
    name: "Test runner",
    summary: "2 retries before clean pass",
    steps: [
      {
        tool: "read",
        label: "vitest run (exit 1)",
        start: 2.4,
        end: 5.0,
        result: "Retry #1 · $2.40",
      },
      {
        tool: "think",
        label: "Fix missing import",
        start: 5.0,
        end: 7.0,
        result: "Passed",
      },
    ],
  },
];

const BENCH_STATS = [
  { label: "Quora QQP sweep", value: "40,430 pairs" },
  { label: "LM Arena prompts", value: "63,796 prompts" },
  { label: "Adversarial traps", value: "2,902 traps" },
  { label: "HNSW vector index", value: "500K vectors" },
] as const;

export function ArchitectureBento() {
  return (
    <section aria-labelledby="architecture-heading" className="py-16 sm:py-24 lg:py-0">
      <div className="ic-screen lg:flex lg:flex-col lg:justify-center">
        <div className="mb-10 max-w-2xl sm:mb-12 lg:mb-8">
          <h2
            id="architecture-heading"
            className="text-[clamp(1.95rem,4.2vw,3.25rem)] font-semibold leading-[1.02] tracking-[-0.04em] text-balance text-ink"
          >
            The details are
            <br />
            the architecture.
          </h2>
          <p className="mt-3.5 text-[16.5px] leading-relaxed text-muted sm:text-[17.5px]">
            Lossless by design. Inferencache never intercepts your agent, never mutates tool output,
            and never sends a single byte off your machine.
          </p>
        </div>

        {/* Fleet-style 2x2 1px-seamed hairline grid, a row a screen: the first under the heading, the second on its own. */}
        <div className="ic-bento-frame grid grid-cols-1 gap-px md:grid-cols-2">
          {/* Cell 1: Read-only disk path */}
          <div className="flex min-h-[380px] flex-col justify-between gap-8 bg-paper p-6 sm:p-9">
            <div className="max-w-md">
              <h3 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
                Read-only logs, zero hooks
              </h3>
              <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted">
                Reads the JSONL transcripts your agents already write to disk. Claude Code Tool Search,
                Remote Control, and streaming outputs stay 100% untouched.
              </p>
            </div>

            <div className="rounded-[18px] border border-rule bg-card p-5">
              <div className="space-y-2.5 font-mono text-[12px]">
                {[
                  { path: "~/.claude/projects", agent: "Claude Code", dot: "var(--lane-ttl)" },
                  { path: "~/.codex/sessions", agent: "Codex", dot: "var(--lane-mcp)" },
                  { path: "~/.gemini/antigravity/brain", agent: "Antigravity", dot: "var(--lane-route)" },
                ].map((src) => (
                  <div
                    key={src.path}
                    className="flex items-center justify-between gap-3 rounded-xl border border-rule bg-paper/70 px-3.5 py-2.5"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: src.dot }}
                      />
                      <span className="truncate text-ink">{src.path}</span>
                    </span>
                    <span className="shrink-0 text-[11px] text-faint">read-only</span>
                  </div>
                ))}
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-rule pt-3.5 font-mono text-[11.5px] text-muted">
                <span>0 hooks · 0 BASE_URL proxy</span>
                <span className="text-lane-route">0 runtime deps</span>
              </div>
            </div>
          </div>

          {/* Cell 2: Privacy & loopback hardening */}
          <div className="flex min-h-[380px] flex-col justify-between gap-8 bg-paper p-6 sm:p-9">
            <div className="max-w-md">
              <h3 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
                Loopback-locked &amp; symlink-safe
              </h3>
              <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted">
                Binds strictly to 127.0.0.1, rejects cross-site fetches and DNS rebinding, skips symlinks
                with O_NOFOLLOW, and strips credential paths before display.
              </p>
            </div>

            <div className="rounded-[18px] border border-rule bg-card p-5">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex size-8 items-center justify-center rounded-xl bg-wash text-ink ring-1 ring-rule">
                    <Lock className="size-4" aria-hidden="true" />
                  </span>
                  <div>
                    <p className="font-mono text-[12.5px] font-medium text-ink">127.0.0.1:8788</p>
                    <p className="text-[11.5px] text-faint">Localhost only · zero telemetry</p>
                  </div>
                </div>
                <Shield className="size-4 text-lane-route" aria-hidden="true" />
              </div>

              <div className="grid grid-cols-2 gap-2 font-mono text-[11.5px]">
                {[
                  ["CSP", "script-src 'self'"],
                  ["Symlinks", "lstat + O_NOFOLLOW"],
                  ["Host lock", "loopback only"],
                  ["Redacted", ".env · .ssh · .aws"],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-xl border border-rule bg-paper/70 px-3 py-2">
                    <div className="text-[10.5px] text-faint">{k}</div>
                    <div className="mt-0.5 truncate text-ink">{v}</div>
                  </div>
                ))}
              </div>

              <div className="mt-4 flex justify-end">
                <Link
                  href="/docs/privacy"
                  className="inline-flex items-center gap-1 text-[13px] font-medium text-ink transition-colors hover:text-accent"
                >
                  <span>Read security model</span>
                  <ArrowUpRight className="size-3.5" aria-hidden="true" />
                </Link>
              </div>
            </div>
          </div>

        </div>
      </div>

      <div className="ic-screen lg:flex lg:flex-col lg:justify-center mt-4 md:mt-px lg:mt-0">
        <div className="mb-10 max-w-2xl sm:mb-12 lg:mb-8">
          <h2
            id="architecture-proof-heading"
            className="text-[clamp(1.95rem,4.2vw,3.25rem)] font-semibold leading-[1.02] tracking-[-0.04em] text-balance text-ink"
          >
            Measured,
            <br />
            not guessed.
          </h2>
          <p className="mt-3.5 text-[16.5px] leading-relaxed text-muted sm:text-[17.5px]">
            Wait time split into thinking and tools, subagents checked for the model they run on,
            and every claim backed by a benchmark you can rerun.
          </p>
        </div>

        <div className="ic-bento-frame grid grid-cols-1 gap-px md:grid-cols-2">
          {/* Cell 3: Kokonut UI AIAgentLanes — Thinking vs tool wait & subagent routing */}
          <div className="flex min-h-[380px] flex-col justify-between gap-7 bg-paper p-6 sm:p-9">
            <div className="max-w-md">
              <h3 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
                Subagent routing &amp; wait-time economics
              </h3>
              <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted">
                Splits wall-clock wait into model thinking versus tool execution, and flags subagents
                inheriting flagship models for simple read-only tasks.
              </p>
            </div>

            <AIAgentLanes
              task="Forensic trace: refactor auth middleware"
              lanes={FORENSIC_LANES}
              answer="Switching read-only Explore subagents from Opus to flash and paging the 48 KB read saves ~42% on this branch."
              className="max-w-none"
            />
          </div>

          {/* Cell 4: Public R&D benchmarks */}
          <div className="flex min-h-[380px] flex-col justify-between gap-8 bg-paper p-6 sm:p-9">
            <div className="max-w-md">
              <h3 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
                Background research: why there&apos;s no response cache
              </h3>
              <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted">
                Inferencache started as a semantic cache for AI responses. We measured it first: matching
                prompts by similarity returns wrong answers on negations, numbers, and stateful prompts,
                so the product became this log audit instead. The harness is open, so you can rerun it.
              </p>
            </div>

            <div className="rounded-[18px] border border-rule bg-card p-5">
              <div className="divide-y divide-rule">
                {BENCH_STATS.map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between py-2.5 first:pt-0 last:pb-0"
                  >
                    <span className="text-[13.5px] text-muted">{row.label}</span>
                    <span className="font-mono text-[13px] font-medium text-ink tabular-nums">
                      {row.value}
                    </span>
                  </div>
                ))}
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-rule pt-4">
                <span className="font-mono text-[11.5px] text-faint">packages/bench · Apache-2.0</span>
                <Link
                  href="/benchmarks"
                  className="inline-flex items-center gap-1 text-[13px] font-medium text-ink transition-colors hover:text-accent"
                >
                  <span>See the research</span>
                  <ArrowUpRight className="size-3.5" aria-hidden="true" />
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

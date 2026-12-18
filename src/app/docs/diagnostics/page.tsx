import type { Metadata } from "next";
import { CodeBlock } from "@/components/CodeBlock";
import { LocalDiagnosticsPanel } from "@/components/LocalDiagnosticsPanel";

export const metadata: Metadata = {
  title: "Local Agent Diagnostics",
  description:
    "Read-only local forensics for Claude Code, Codex, and Antigravity transcripts. Diagnose 5m/1h TTL cache breaks, non-cache fresh-work burn, unused MCP schema tax, jumbo payloads, retry spirals, subagent routing, and parse health.",
  alternates: { canonical: "/docs/diagnostics" },
};

const LOG_SOURCES = [
  {
    agent: "Claude Code",
    path: "~/.claude/projects (plus plan tier fields in ~/.claude.json)",
    override: "CLAUDE_CONFIG_DIR",
    notes: "Claude Code prunes logs older than 30 days by default unless cleanupPeriodDays is raised.",
  },
  {
    agent: "Codex",
    path: "~/.codex/sessions and ~/.codex/archived_sessions",
    override: "CODEX_HOME",
    notes: "Subtracts OpenAI cached_input_tokens from input totals and reads 5-hour / weekly quota bars.",
  },
  {
    agent: "Antigravity",
    path: "~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl",
    override: "ANTIGRAVITY_HOME",
    notes: "Explicitly skips transcript_full.jsonl, browser_sandbox/, and scratch/ to avoid double counting.",
  },
] as const;

export default function DiagnosticsDocsPage() {
  return (
    <article className="space-y-10">
      <header className="space-y-3">
        <div className="font-mono text-[12px] text-ink-3">Documentation · Local Diagnostics</div>
        <h1 className="text-[30px] font-semibold leading-[1.12] tracking-[-0.035em] text-ink sm:text-[38px]">
          Local agent diagnostics
        </h1>
        <p className="text-[15px] leading-[1.65] text-ink-2">
          Passive token counters (<code className="font-mono text-[13px] text-ink">ccusage</code>,{" "}
          <code className="font-mono text-[13px] text-ink">tokscale</code>) show aggregate totals without root causes,
          while output-rewriting proxies and hooks (<code className="font-mono text-[13px] text-ink">headroom</code>,{" "}
          <code className="font-mono text-[13px] text-ink">rtk</code>) mutate tool outputs and can break Claude Code
          Tool Search or Remote Control. Inferencache reads existing local transcripts 100% read-only—valuing work at
          standard API list prices so quota burn, cache cliffs, and context waste become actionable.
        </p>
      </header>

      <section className="space-y-4">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">Quick audit commands</h2>
        <CodeBlock
          label="Dashboard & terminal forensics"
          code={`# Launch local dashboard and open browser
npx @inferencache/cache dashboard --open

# Compact terminal audit, per-agent filter, or structured JSON
npx @inferencache/cache usage --compact
npx @inferencache/cache usage --range 30d --agent claude
npx @inferencache/cache usage --range 30d --json`}
        />
      </section>

      <section className="space-y-4">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">Interactive 30-day sample findings</h2>
        <p className="text-[14px] leading-[1.65] text-ink-2">
          Measured across 161 local sessions (104 Claude Code and 57 Antigravity). Switch tabs to inspect the evidence
          and recommended next step for each finding.
        </p>
        <LocalDiagnosticsPanel />
      </section>

      <section className="space-y-6">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">Forensic dimensions measured</h2>

        <div id="idle-cliff" className="scroll-mt-12 space-y-2 border-t border-line pt-5">
          <h3 className="text-[16px] font-medium text-ink">
            1. TTL-aware cache-break forensics &amp; non-cache (&ldquo;fresh work&rdquo;) split
          </h3>
          <p className="text-[14px] leading-[1.65] text-ink-2">
            A 97% aggregate cache hit rate can still burn through 5-hour and weekly quotas when multi-hundred-thousand
            token threads replay on every turn or drop cold after a pause. Inferencache separates{" "}
            <strong className="font-medium text-ink">non-cache (&ldquo;fresh work&rdquo;)</strong> spend (fresh input,
            cold cache writes, and output generation) from discounted{" "}
            <strong className="font-medium text-ink">cache-read</strong> replay, and classifies warm-to-cold drops on{" "}
            <code className="font-mono text-[12.5px] text-ink">&gt;=20k</code> contexts into{" "}
            <code className="font-mono text-[12.5px] text-ink">5m</code> vs{" "}
            <code className="font-mono text-[12.5px] text-ink">1h</code> idle TTL expirations, mid-session prompt/tool
            shape mutations, and active misses.
          </p>
        </div>

        <div id="schema-tax" className="scroll-mt-12 space-y-2 border-t border-line pt-5">
          <h3 className="text-[16px] font-medium text-ink">2. Unused MCP &amp; tool schema tax</h3>
          <p className="text-[14px] leading-[1.65] text-ink-2">
            Declared MCP servers attach JSON tool definitions to Turn 1 of sessions even when never invoked.
            Inferencache estimates Turn-1 schema overhead conservatively from serialized JSON bytes (~4 characters per
            token) and ranks idle MCP servers with zero or near-zero calls so you can disable unused servers cleanly via{" "}
            <code className="font-mono text-[12.5px] text-ink">/mcp</code> without interfering with Claude Code Tool
            Search.
          </p>
        </div>

        <div id="payload-bloat" className="scroll-mt-12 space-y-2 border-t border-line pt-5">
          <h3 className="text-[16px] font-medium text-ink">3. Payload, whole-file &amp; screenshot bloat</h3>
          <p className="text-[14px] leading-[1.65] text-ink-2">
            Flags jumbo tool outputs (<code className="font-mono text-[12.5px] text-ink">&gt;=16 KB</code>), unpaged
            whole-file reads, verbose shell dumps, and repeated screenshots carried turn after turn. Downstream re-read
            amplification multiplies payload size by remaining turns in the session, strictly bounded by the next
            context compaction or reset and capped at actual logged cache-read tokens.
          </p>
        </div>

        <div id="wait-routing" className="scroll-mt-12 space-y-2 border-t border-line pt-5">
          <h3 className="text-[16px] font-medium text-ink">
            4. Thinking vs. tool wait-time, retry spirals &amp; subagent routing
          </h3>
          <p className="text-[14px] leading-[1.65] text-ink-2">
            Splits wall-clock wait into model thinking versus tool streaming and execution (filtering out{" "}
            <code className="font-mono text-[12.5px] text-ink">&gt;5m</code> user idle gaps), clusters recurring tool
            errors and <code className="font-mono text-[12.5px] text-ink">&gt;=3x</code> retry spirals with their
            recovery cost, and surfaces subagents inheriting expensive flagship models when Flash or Sonnet fits
            read-only research.
          </p>
        </div>

        <div id="branches-health" className="scroll-mt-12 space-y-2 border-t border-line pt-5">
          <h3 className="text-[16px] font-medium text-ink">
            5. Git-branch spend, hot files &amp; parse-health / schema-drift diagnostics
          </h3>
          <p className="text-[14px] leading-[1.65] text-ink-2">
            Attributes token burn and thinking time to specific git branches and repeatedly whole-read workspace files
            (excluding sensitive dotfiles and credential paths), while auditing transcript{" "}
            <strong className="font-medium text-ink">parse health and schema drift</strong> so malformed JSONL lines or
            upstream agent log changes are surfaced explicitly instead of silently dropped.
          </p>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">Local log sources</h2>
        <div className="ic-panel divide-y divide-line overflow-hidden">
          {LOG_SOURCES.map((src) => (
            <div key={src.agent} className="space-y-1.5 p-4 sm:p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-[14px] font-medium text-ink">{src.agent}</span>
                <code className="font-mono text-[11.5px] text-ink-3">Override: {src.override}</code>
              </div>
              <div className="font-mono text-[12px] text-ink-2 [overflow-wrap:anywhere]">{src.path}</div>
              <p className="text-[13px] leading-relaxed text-ink-3">{src.notes}</p>
            </div>
          ))}
        </div>
      </section>
    </article>
  );
}

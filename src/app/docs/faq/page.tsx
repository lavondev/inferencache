import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "FAQ",
  description:
    "Frequently asked questions about Inferencache: API list-price math vs flat subscriptions, zero-proxy local logs, Codex support, Antigravity exclusions, and dashboard security.",
  alternates: { canonical: "/docs/faq" },
};

const FAQS = [
  {
    id: "subscription-vs-api-price",
    q: "Are the dollar numbers what I actually paid on my subscription?",
    a: "No. Flat-rate plans (like Claude Pro at $20/mo or Max at $100-$200/mo) cost the same each month regardless of token count. Inferencache prices tokens at standard API list rates so heterogeneous token types (uncached input, 5m/1h cache writes, cache reads, and model output) normalize onto one honest weight—making warm-to-cold cache breaks, failed-tool recovery turns, and model-routing overhead directly comparable. On flat-rate plans, cutting those leaks stretches 5-hour and weekly quotas and lowers turn latency; on pay-as-you-go API keys, they map directly to your bill.",
  },
  {
    id: "zero-proxy-overhead",
    q: "Does Inferencache proxy, hook, or slow down Claude Code, Codex, or Antigravity?",
    a: "No. Local Agent Diagnostics (dashboard and usage) never sit in the request path, install no shell hooks, never mutate tool outputs, and add zero latency. That means Claude Code deferred Tool Search and Remote Control continue working untouched, and models never flag rewritten outputs as tampered. Inferencache simply reads the local .jsonl transcripts already written to disk.",
  },
  {
    id: "codex-support",
    q: "How does Codex support work?",
    a: "Inferencache reads Codex rollout transcripts from ~/.codex/sessions and ~/.codex/archived_sessions, subtracts OpenAI's cached_input_tokens from input totals, renders reported 5-hour and weekly quota bars, and extracts git branches, subagent parent links, tool payload sizes (>=16 KB jumbos), file touches, error clusters, and bounded turn wait times. If a new Codex build changes log fields, Parse Health flags the drift immediately and you can override paths via CODEX_HOME.",
  },
  {
    id: "antigravity-plan-multiple",
    q: "Why doesn't Antigravity show a monthly plan tier by default?",
    a: "Antigravity's local transcripts record tokens, tool calls, MCP servers, subagent launches, and step timestamps, but not your Google AI subscription tier or quota percentages. Pass --antigravity-plan-usd 20 (or set INFERENCACHE_ANTIGRAVITY_PLAN_USD) if you want optional plan-price context alongside your diagnostics.",
  },
  {
    id: "schema-reread-accuracy",
    q: "How accurate are TTL cache breaks, schema tokens, and re-read amplification numbers?",
    a: "Inferencache prefers conservative, bounded math over inflated counters. For Claude Code, Inferencache tracks chronological 5-minute vs 1-hour cache-creation buckets across turns; for Codex and Antigravity (which do not log explicit TTLs on disk), idle breaks use a labeled >=5m estimate. Tool and MCP schema tokens are estimated from serialized JSON bytes (~4 characters per token), and downstream payload amplification caps strictly at the next context compaction or reset—never exceeding actual logged cache-read tokens.",
  },
  {
    id: "parse-health-schema-drift",
    q: "What happens when an agent updates its JSONL format or adds a brand-new model?",
    a: "Instead of crashing, polluting --json stdout, or silently dropping turns, Inferencache tracks per-tool Parse Health across every scanned file—flagging malformed lines, unrecognized token-bearing record types, missing usage fields, and unpriced models. Turns on unpriced models are labeled 'not priced' (or '+' on partial totals) rather than being falsely valued at $0.00.",
  },
  {
    id: "semantic-caching-agents",
    q: "Why shouldn't I use semantic response caching or lossy prompt compression on coding agents?",
    a: "Stateful coding-agent turns depend on exact line numbers, live diffs, and changing tool outputs. Naive cosine semantic caches fail on negations, numbers, and state (see /benchmarks for our open-source R&D reproductions across Quora QQP, LM Arena, and 2,902 evil-twin traps), while lossy CLI output rewriters can break auto-mode reviews or trigger model tampering heuristics. Preserving byte-exact provider prefix caching and fixing MCP/payload/retry waste losslessly from local logs gives clean wins with zero corruption risk.",
  },
  {
    id: "dashboard-dns",
    q: "Can external websites read the local dashboard on localhost:8788?",
    a: "No. The dashboard binds to 127.0.0.1, answers only to loopback Host headers (localhost, 127.0.0.1, [::1]) and blocks cross-site fetches, so a page in another browser tab cannot query it through DNS rebinding.",
  },
  {
    id: "retention-and-exclusions",
    q: "Why didn't Claude Code logs go back more than 30 days, and what does Antigravity skip?",
    a: "Claude Code automatically prunes local transcripts older than 30 days unless you raise cleanupPeriodDays in your Claude settings. For Antigravity, Inferencache reads only each session's compact transcript.jsonl and skips transcript_full.jsonl, browser_sandbox/, and scratch/ to avoid double-counting or scanning large artifacts.",
  },
] as const;

const FAQ_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQS.map((item) => ({
    "@type": "Question",
    name: item.q,
    acceptedAnswer: {
      "@type": "Answer",
      text: item.a,
    },
  })),
};

export default function FaqDocsPage() {
  return (
    <article className="space-y-8">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(FAQ_JSON_LD).replace(/</g, "\\u003c"),
        }}
      />

      <header className="space-y-3">
        <div className="font-mono text-[12px] text-ink-3">Documentation · FAQ</div>
        <h1 className="text-[30px] font-semibold leading-[1.12] tracking-[-0.035em] text-ink sm:text-[38px]">
          Frequently asked questions
        </h1>
        <p className="text-[15px] leading-[1.65] text-ink-2">
          Exact math caveats, what Inferencache reads on disk, parse-health resilience, and why coding-agent diagnostics
          stay lossless and zero-proxy.
        </p>
      </header>

      <div className="divide-y divide-line border-t border-b border-line">
        {FAQS.map((item) => (
          <section key={item.id} id={item.id} className="scroll-mt-12 py-6">
            <h2 className="text-[16px] font-medium leading-snug text-ink">{item.q}</h2>
            <p className="mt-2.5 text-[14px] leading-[1.68] text-ink-2 [overflow-wrap:anywhere]">{item.a}</p>
          </section>
        ))}
      </div>
    </article>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { CodeBlock } from "@/components/CodeBlock";

export const metadata: Metadata = {
  title: "Documentation",
  description:
    "Quickstart and technical documentation for Inferencache: zero-dependency, read-only local diagnostics for Claude Code, Codex, and Antigravity transcripts.",
  alternates: { canonical: "/docs" },
};

const GUIDES = [
  {
    href: "/docs/diagnostics",
    title: "Local Agent Diagnostics",
    body: "How Inferencache audits Claude Code, Codex, and Antigravity logs for 5m/1h TTL cache breaks, non-cache fresh-work burn, unused MCP schemas, jumbo payloads, retry spirals, subagent routing, and parse health.",
  },
  {
    href: "/docs/cli",
    title: "CLI Reference",
    body: "Every command, flag (--open, --compact, --agent, --range, --json) and environment variable.",
  },
  {
    href: "/docs/privacy",
    title: "Privacy & Security",
    body: "Read-only symlink-safe log inspection, loopback Host validation, strict zero-inline CSP, and Apache-2.0 guarantees.",
  },
  {
    href: "/docs/faq",
    title: "FAQ & Math Caveats",
    body: "Straight answers on API list-price valuation, retention limits, bounded amplification math, and why multi-turn agent loops should not be semantically cached.",
  },
  {
    href: "/benchmarks",
    title: "Open-Source R&D Benchmarks",
    body: "Reproducible open-source R&D research (packages/bench) demonstrating why naive cosine-similarity semantic caches fail on negations, numbers, and state.",
  },
] as const;

export default function DocsOverviewPage() {
  return (
    <article className="space-y-10">
      <header className="space-y-3">
        <div className="font-mono text-[12px] text-ink-3">Documentation · Quickstart</div>
        <h1 className="text-[30px] font-semibold leading-[1.12] tracking-[-0.035em] text-ink sm:text-[38px]">
          Inferencache documentation
        </h1>
        <p className="text-[15px] leading-[1.65] text-ink-2">
          Inferencache is an Apache-2.0, zero-dependency local forensics tool for{" "}
          <strong className="font-medium text-ink">Claude Code</strong>,{" "}
          <strong className="font-medium text-ink">Codex</strong>, and{" "}
          <strong className="font-medium text-ink">Antigravity</strong>. It audits the session transcripts already saved
          on your disk read-only—with zero hooks, zero <code className="font-mono text-[13px] text-ink">BASE_URL</code>{" "}
          proxy, and zero mutated CLI outputs—to explain why coding agents burn context, cache, and 5-hour or weekly
          quotas.
        </p>
      </header>

      <section className="space-y-4">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">30-second quickstart</h2>
        <p className="text-[14px] leading-[1.65] text-ink-2">
          Requires <strong className="font-medium text-ink">Node.js 20 or newer</strong>. Because{" "}
          <code className="font-mono text-[12.5px] text-ink">@inferencache/cache</code> has zero external runtime
          dependencies, run it straight from <code className="font-mono text-[12.5px] text-ink">npx</code>:
        </p>

        <CodeBlock
          label="1. Open the local forensics dashboard (zero proxy)"
          code={`npx @inferencache/cache dashboard --open
# Serves http://localhost:8788/dashboard (127.0.0.1 loopback only)`}
        />

        <CodeBlock
          label="2. Audit from your terminal (compact, per-agent & JSON)"
          code={`npx @inferencache/cache usage --compact
npx @inferencache/cache usage --range 30d --agent claude
npx @inferencache/cache usage --range 30d --agent codex
npx @inferencache/cache usage --range 30d --agent antigravity
npx @inferencache/cache usage --range 30d --json`}
        />
      </section>

      <section className="space-y-4">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">How Inferencache compares</h2>
        <div className="ic-panel divide-y divide-line overflow-hidden sm:hidden">
          <div className="space-y-1.5 p-4">
            <div className="text-[14px] font-medium text-ink">Passive token counters (ccusage, tokscale)</div>
            <p className="text-[13px] text-ink-2">
              Total tokens and list-price spend, but cannot show why a 97% cache hit rate still burns quotas via TTL
              breaks, idle MCP schemas, or jumbo tool outputs.
            </p>
          </div>
          <div className="space-y-1.5 p-4">
            <div className="text-[14px] font-medium text-ink">Output-mutating proxies &amp; hooks (headroom, rtk)</div>
            <p className="text-[13px] text-ink-2">
              Intercept BASE_URL or rewrite CLI outputs in flight—risking lost context or breaking Claude Code Tool
              Search and Remote Control.
            </p>
          </div>
          <div className="space-y-1.5 p-4">
            <div className="text-[14px] font-medium text-ink">Inferencache (read-only local forensics)</div>
            <p className="text-[13px] text-ink-2">
              100% lossless, zero hooks, zero proxy for coding agents. Pinpoints 5m/1h TTL breaks, non-cache fresh work,
              unused MCP schemas, payload amplification, retry spirals, subagent routing, and parse health.
            </p>
          </div>
        </div>
        <div className="ic-panel hidden overflow-x-auto sm:block">
          <table className="w-full border-collapse text-left text-[13.5px]">
            <thead>
              <tr className="border-b border-line text-[11.5px] font-medium text-ink-3">
                <th className="px-4 py-3">Approach</th>
                <th className="px-4 py-3">Examples</th>
                <th className="px-4 py-3">Request path</th>
                <th className="px-4 py-3">What you get</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              <tr>
                <td className="px-4 py-3.5 font-medium text-ink">Passive token counters</td>
                <td className="px-4 py-3.5 font-mono text-[12px] text-ink-2">ccusage, tokscale</td>
                <td className="px-4 py-3.5 text-ink-2">Read-only logs</td>
                <td className="px-4 py-3.5 text-ink-2">Aggregate token &amp; cost totals without root-cause forensics</td>
              </tr>
              <tr>
                <td className="px-4 py-3.5 font-medium text-ink">Lossy proxies &amp; CLI hooks</td>
                <td className="px-4 py-3.5 font-mono text-[12px] text-ink-2">headroom, rtk</td>
                <td className="px-4 py-3.5 text-ink-2">Hooks / BASE_URL proxy</td>
                <td className="px-4 py-3.5 text-ink-2">
                  Mutates outputs in flight; can break Tool Search or Remote Control
                </td>
              </tr>
              <tr>
                <td className="px-4 py-3.5 font-medium text-ink">Inferencache</td>
                <td className="px-4 py-3.5 font-mono text-[12px] text-ink">@inferencache/cache</td>
                <td className="px-4 py-3.5 text-ink-2">Read-only logs (0 hooks)</td>
                <td className="px-4 py-3.5 text-ink-2">
                  5m/1h TTL breaks, fresh vs cache split, MCP tax, payload bloat, retries &amp; routing
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">Guides</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {GUIDES.map((g) => (
            <Link
              key={g.href}
              href={g.href}
              className="ic-card group flex flex-col justify-between gap-2 p-4 transition-colors hover:border-line-active"
            >
              <div>
                <h3 className="text-[14.5px] font-medium text-ink transition-colors group-hover:text-accent">
                  {g.title}
                </h3>
                <p className="mt-1.5 text-[13px] leading-[1.6] text-ink-2">{g.body}</p>
              </div>
              <span className="font-mono text-[11.5px] text-ink-3">{g.href}</span>
            </Link>
          ))}
        </div>
      </section>
    </article>
  );
}

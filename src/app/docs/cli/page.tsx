import type { Metadata } from "next";
import { CodeBlock } from "@/components/CodeBlock";

export const metadata: Metadata = {
  title: "CLI Reference",
  description:
    "Complete CLI reference, flags, environment variables and local HTTP routes for @inferencache/cache.",
  alternates: { canonical: "/docs/cli" },
};

const COMMANDS = [
  {
    cmd: "dashboard",
    port: "8788",
    desc: "Serves the local web UI (Overview, Diagnostics, Sessions & Work) with zero proxy overhead (--open to launch browser). Moves to the next free port when 8788 is taken.",
  },
  {
    cmd: "usage",
    port: "none",
    desc: "Prints local agent diagnostics in your terminal (--compact for 78-col card, --agent claude|codex|antigravity, --range 24h|7d|30d|3m, --json).",
  },
] as const;

const FLAGS = [
  { flag: "--compact", def: "false", env: "none", desc: "Print a screenshot-ready 78-column monochrome card for usage (ignored with --json)" },
  { flag: "--agent <NAME>", def: "all", env: "none", desc: "Scope usage audit to one agent: claude, codex, or antigravity" },
  { flag: "--open", def: "false", env: "none", desc: "Open http://localhost:8788/dashboard in your default browser when dashboard starts" },
  { flag: "--range <PERIOD>", def: "7d", env: "none", desc: "Audit window for usage: 24h, 7d, 30d, or 3m" },
  { flag: "--json", def: "false", env: "none", desc: "Pure machine-readable JSON on stdout for usage" },
  { flag: "--port <N>", def: "8788", env: "none", desc: "Port for the dashboard. A port you pass must be free; without one, the next free port is used" },
  { flag: "--host <ADDR>", def: "127.0.0.1", env: "INFERENCACHE_HOST", desc: "Address to listen on" },
  { flag: "--claude-plan-usd <N>", def: "Auto-detected", env: "INFERENCACHE_CLAUDE_PLAN_USD", desc: "Optional: override monthly Claude plan price" },
  { flag: "--codex-plan-usd <N>", def: "Auto-detected", env: "INFERENCACHE_CODEX_PLAN_USD", desc: "Optional: override monthly Codex/ChatGPT plan price" },
  { flag: "--antigravity-plan-usd <N>", def: "Unset", env: "INFERENCACHE_ANTIGRAVITY_PLAN_USD", desc: "Optional: supply monthly Antigravity/Google AI plan price" },
] as const;

const ROUTES = [
  { route: "/dashboard", target: "Self-contained local web UI (/ redirects here)" },
  { route: "/_inferencache/usage?range=7d", target: "Local Claude Code, Codex, and Antigravity diagnostics JSON (optional &agent=claude|codex|antigravity)" },
  { route: "/_inferencache/health", target: "Local server health check" },
] as const;

export default function CliDocsPage() {
  return (
    <article className="space-y-10">
      <header className="space-y-3">
        <div className="font-mono text-[12px] text-ink-3">Documentation · CLI</div>
        <h1 className="text-[30px] font-semibold leading-[1.12] tracking-[-0.035em] text-ink sm:text-[38px]">
          CLI reference
        </h1>
        <p className="text-[15px] leading-[1.65] text-ink-2">
          All commands ship inside <code className="font-mono text-[13px] text-ink">@inferencache/cache</code> with zero
          external runtime dependencies on Node.js 20 or newer.
        </p>
      </header>

      <section className="space-y-4">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">Commands</h2>
        <div className="ic-panel overflow-x-auto">
          <table className="w-full min-w-[540px] border-collapse text-left text-[13.5px]">
            <thead>
              <tr className="border-b border-line text-[11.5px] font-medium text-ink-3">
                <th className="px-4 py-3">Command</th>
                <th className="px-4 py-3">Default port</th>
                <th className="px-4 py-3">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {COMMANDS.map((row) => (
                <tr key={row.cmd}>
                  <td className="px-4 py-3 font-mono font-medium text-ink">{row.cmd}</td>
                  <td className="px-4 py-3 font-mono text-[12px] text-ink-3">{row.port}</td>
                  <td className="px-4 py-3 text-ink-2">{row.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">Flags &amp; environment variables</h2>
        <div className="ic-panel overflow-x-auto">
          <table className="w-full min-w-[620px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-line text-[11.5px] font-medium text-ink-3">
                <th className="px-4 py-3">Flag</th>
                <th className="px-4 py-3">Default</th>
                <th className="px-4 py-3">Env var</th>
                <th className="px-4 py-3">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {FLAGS.map((row) => (
                <tr key={row.flag}>
                  <td className="px-4 py-3 whitespace-nowrap font-mono text-[12px] font-medium text-ink">{row.flag}</td>
                  <td className="px-4 py-3 whitespace-nowrap font-mono text-[11.5px] text-ink-3">{row.def}</td>
                  <td className="px-4 py-3 font-mono text-[11.5px] text-ink-3">{row.env}</td>
                  <td className="px-4 py-3 text-ink-2">{row.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">HTTP routes</h2>
        <div className="ic-panel divide-y divide-line overflow-hidden">
          {ROUTES.map((r) => (
            <div key={r.route} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
              <code className="shrink-0 font-mono text-[12.5px] font-medium text-ink">{r.route}</code>
              <span className="text-[13px] text-ink-2 sm:text-right">{r.target}</span>
            </div>
          ))}
        </div>
      </section>

      <section id="source" className="scroll-mt-12 space-y-4">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">Run from source</h2>
        <CodeBlock
          label="From a local git clone (zero npm install; Node >= 22.18)"
          code={`git clone https://github.com/lavondev/inferencache.git
cd inferencache
npm run start -w @inferencache/cache -- dashboard --open
npm run start -w @inferencache/cache -- usage --compact --range 30d`}
        />
        <p className="text-[13px] leading-relaxed text-ink-3">
          Override default transcript directories when needed via{" "}
          <code className="font-mono text-[12px] text-ink-2">CLAUDE_CONFIG_DIR</code>,{" "}
          <code className="font-mono text-[12px] text-ink-2">CODEX_HOME</code>, and{" "}
          <code className="font-mono text-[12px] text-ink-2">ANTIGRAVITY_HOME</code>.
        </p>
      </section>
    </article>
  );
}

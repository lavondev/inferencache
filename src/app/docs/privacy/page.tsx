import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy & Security",
  description:
    "How Inferencache keeps your agent logs and prompts on your machine: read-only, symlink-safe log reading, a loopback-only dashboard, and a strict CSP.",
  alternates: { canonical: "/docs/privacy" },
};

const BOUNDARY_ROWS = [
  {
    surface: "localhost:8788",
    scope: "Reads ~/.claude/projects, ~/.gemini/antigravity/brain, ~/.codex/sessions",
    network: "Read-only local disk",
  },
  {
    surface: "External servers",
    scope: "Zero prompt uploads, zero code telemetry, zero tracking beacons",
    network: "Blocked in local mode",
  },
] as const;

const HARDENING = [
  {
    title: "Symlink-safe, bounded disk inspection",
    body: "Local readers ignore symlinks (lstat + O_NOFOLLOW), cap single-line and config reads, and exclude sensitive dotfiles and credentials (.env* except templates, .ssh/, .aws/, private keys) from workspace diagnostics.",
  },
  {
    title: "DNS-rebinding and cross-site fetch protection",
    body: "The dashboard binds to 127.0.0.1 by default, reject non-loopback Host headers (allowing only localhost, 127.0.0.1, [::1]), and reject cross-site fetches (Sec-Fetch-Site: cross-site or non-local Origin).",
  },
  {
    title: "Self-contained strict-CSP dashboard",
    body: "The local dashboard bundles all assets locally and sends a strict zero-'unsafe-inline' CSP (script-src 'self'; style-src 'self'), X-Frame-Options: DENY, and X-Content-Type-Options: nosniff.",
  },
] as const;

export default function PrivacyDocsPage() {
  return (
    <article className="space-y-10">
      <header className="space-y-3">
        <div className="font-mono text-[12px] text-ink-3">Documentation · Privacy &amp; Security</div>
        <h1 className="text-[30px] font-semibold leading-[1.12] tracking-[-0.035em] text-ink sm:text-[38px]">
          Read-only and local. Nothing leaves your machine.
        </h1>
        <p className="text-[15px] leading-[1.65] text-ink-2">
          Inferencache runs as a single local Node.js process with zero telemetry and zero runtime dependencies.
        </p>
      </header>

      <section className="space-y-4">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">Local execution boundary</h2>
        <div className="ic-panel overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-4 py-3 sm:px-5">
            <span className="text-[12.5px] font-medium text-ink">Surface &amp; network scope</span>
            <span className="font-mono text-[11px] text-ink-3">0 bytes uploaded</span>
          </div>
          <div className="divide-y divide-line">
            {BOUNDARY_ROWS.map((row) => (
              <div key={row.surface} className="px-4 py-3.5 sm:px-5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-mono text-[13px] font-medium text-ink">{row.surface}</span>
                  <span className="font-mono text-[11.5px] text-ink-3">{row.network}</span>
                </div>
                <p className="mt-1 text-[13px] leading-relaxed text-ink-2">{row.scope}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">Security hardening</h2>
        <div className="divide-y divide-line border-t border-b border-line">
          {HARDENING.map((item) => (
            <div key={item.title} className="py-4">
              <h3 className="text-[15px] font-medium text-ink">{item.title}</h3>
              <p className="mt-1.5 text-[13.5px] leading-[1.65] text-ink-2">{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-3 border-t border-line pt-6">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">Apache-2.0 open-core commitment</h2>
        <p className="text-[14px] leading-[1.65] text-ink-2">
          The local CLI (<code className="font-mono text-[12.5px] text-ink">dashboard</code>,{" "}
          <code className="font-mono text-[12.5px] text-ink">usage</code>), agent diagnostics, and
          reproducible benchmark harness are licensed under Apache-2.0 and free to self-host forever. Optional future
          Team and Enterprise coordination layers will export structural metrics only (tokens, models, branches, MCP
          names, break counts) and never upload prompts, replies, source code, or secrets.
        </p>
        <p className="text-[14px] leading-[1.65] text-ink-2">
          This website is separate from the tool. It counts page views, and uses of its copy and send buttons, with
          Vercel Web Analytics. The tool on your machine sends nothing.
        </p>
        <p className="text-[13px] text-ink-3">
          To report a security vulnerability privately, see{" "}
          <a
            href="https://github.com/lavondev/inferencache/blob/main/SECURITY.md"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-ink underline underline-offset-4 hover:text-accent"
          >
            SECURITY.md
          </a>
          . For anything else,{" "}
          <a
            href="https://github.com/lavondev/inferencache/issues"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-ink underline underline-offset-4 hover:text-accent"
          >
            open an issue
          </a>
          .
        </p>
      </section>
    </article>
  );
}

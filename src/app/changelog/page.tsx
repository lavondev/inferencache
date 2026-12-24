import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { GITHUB_URL } from "@/lib/links";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";

export const metadata: Metadata = {
  title: "Changelog",
  alternates: { canonical: "/changelog" },
  description:
    "Release history and notable updates to Inferencache (@inferencache/cache), local diagnostics, dashboard UI, and open-source R&D benchmarks.",
};

interface ReleaseEntry {
  version: string;
  date: string;
  tag: string;
  summary: string;
  items: readonly { title: string; detail: string }[];
}

const RELEASES: readonly ReleaseEntry[] = [
  {
    version: "v0.4.1",
    date: "December 24, 2026",
    tag: "Dashboard",
    summary: "Session waves hold still between refreshes, and a session's time leaves out the days you were away.",
    items: [
      {
        title: "Steady session waves",
        detail:
          "The waves in Sessions & Work no longer drop flat and rise again every ten seconds. They change only when a session does.",
      },
      {
        title: "Active time",
        detail:
          "The session panel's \"Ran for\" is now \"Active time\": the time between replies, leaving out pauses over 15 minutes. usage --json carries it as activeMs.",
      },
    ],
  },
  {
    version: "v0.4.0",
    date: "December 22, 2026",
    tag: "Dashboard",
    summary: "Share your own numbers as an image, and see what each session was about and where its cost went.",
    items: [
      {
        title: "Share your numbers",
        detail:
          "The share button turns your totals into an image sized for a post. Images hold counts only, never project names, paths or prompts, and nothing is uploaded.",
      },
      {
        title: "Session titles",
        detail:
          "The most expensive sessions show what they were about, using names your agents already keep on this machine. Titles stay on the dashboard page and out of every export.",
      },
      {
        title: "Where the cost went",
        detail:
          "Each session splits its cost into re-reading context, storing context, new input and output. usage --json carries the same numbers.",
      },
      {
        title: "Every agent has a list",
        detail: "Filtering to one agent shows that agent's own top sessions.",
      },
    ],
  },
  {
    version: "v0.3.4",
    date: "December 22, 2026",
    tag: "Fix",
    summary: "Claude Code screenshots no longer inflate Oversized outputs.",
    items: [
      {
        title: "Images counted as images",
        detail:
          "Images in Claude Code tool results are counted as media, not measured by the length of their base64 text. Text in the same result is still measured.",
      },
    ],
  },
  {
    version: "v0.3.3",
    date: "December 18, 2026",
    tag: "Docs",
    summary: "Clearer first impressions: finished example results, labelled dollar figures, and a glossary.",
    items: [
      {
        title: "Results first",
        detail: "The example audit and subagent trace open on their finished results, then replay.",
      },
      {
        title: "Plain terms",
        detail: "Dollar figures are labelled as API-equivalent, and a glossary explains the terms the page uses.",
      },
      {
        title: "Contributing",
        detail: "New contributing guide and code of conduct, and a list of the log formats that are read and tested.",
      },
    ],
  },
  {
    version: "v0.3.2",
    date: "December 18, 2026",
    tag: "CLI",
    summary: "Two commands, dashboard and usage, and a dashboard that writes nothing to disk.",
    items: [
      {
        title: "Two commands",
        detail: "The CLI runs dashboard and usage. Unreleased commands are removed until they ship.",
      },
      {
        title: "Nothing written to disk",
        detail: "The dashboard no longer opens or creates a database.",
      },
      {
        title: "Clearer errors",
        detail: "An unknown or malformed flag prints a one-line message and the help instead of a stack trace.",
      },
    ],
  },
  {
    version: "v0.3.1",
    date: "December 18, 2026",
    tag: "Dashboard",
    summary: "A dashboard focused on your coding agents: Overview, Diagnostics, and Sessions & Work.",
    items: [
      {
        title: "Three pages",
        detail: "The API Shadow page and its documentation are withdrawn until that feature has been tested and refined.",
      },
    ],
  },
  {
    version: "v0.3.0",
    date: "December 17, 2026",
    tag: "Dashboard rebuild",
    summary:
      "A rebuilt local dashboard whose panels never resize, an overview that fits one screen, and a CLI that finds a free port on its own.",
    items: [
      {
        title: "Rebuilt dashboard",
        detail:
          "Overview, Diagnostics, Sessions & Work and API Shadow are a new React app, bundled into the package with zero runtime dependencies.",
      },
      {
        title: "Panels that keep their size",
        detail:
          "Switching agent, unit or range fades the content across instead of resizing the panel, and the headline figures roll to their new values.",
      },
      {
        title: "An overview that fits one screen",
        detail:
          "The waste summary, the table and the Where it went ring sit above a separate strip of signals. The table shows at most seven periods, with a dash where an agent did no work.",
      },
      {
        title: "A friendlier CLI",
        detail:
          "dashboard moves to the next free port when 8788 is taken, the node:sqlite warning no longer prints, and usage --compact wraps fix titles at word breaks.",
      },
    ],
  },
  {
    version: "v0.2.1",
    date: "December 15, 2026",
    tag: "Initial public release",
    summary:
      "Public Apache-2.0 release of @inferencache/cache with zero runtime dependencies, Node >= 20 support, Windows path hardening, and compiled dist JS for zero-install npx execution.",
    items: [
      {
        title: "Zero-dependency local coding-agent diagnostics",
        detail:
          "Inspect existing local session transcripts for Claude Code, Codex, and Antigravity with zero runtime dependencies, zero hooks, zero BASE_URL proxy, and zero telemetry.",
      },
      {
        title: "Local forensics dashboard & CLI parity",
        detail:
          "Launched npx @inferencache/cache dashboard --open (127.0.0.1:8788/dashboard) alongside compact terminal and JSON audits (usage --compact, --agent, --range, --json).",
      },
      {
        title: "Root-cause forensic detectors",
        detail:
          "Added 5m/1h TTL cache-break forensics, non-cache fresh work vs. cache-read splits, Turn-1 unused MCP schema tax, >=16 KB jumbo payload amplification, retry spirals, subagent flagship-inheritance routing, git-branch spend, and parse-health checks.",
      },
      {
        title: "Optional loopback SDK shadow recorder",
        detail:
          "Pass-through recorder on 127.0.0.1:8787 for direct Anthropic (/v1/*) and OpenAI (/openai/v1/*) SDK apps with --hashes-only support, 0600 SQLite storage, and non-root GHCR Docker image.",
      },
      {
        title: "Privacy & security hardening",
        detail:
          "Enforced zero-'unsafe-inline' CSP, loopback-only Host/Origin checks against DNS rebinding and cross-site fetches, symlink-safe (lstat + O_NOFOLLOW) reads, and automatic redaction of sensitive dotfiles.",
      },
      {
        title: "Open-source R&D benchmarks (@inferencache/bench)",
        detail:
          "Published reproducible semantic-cache benchmark harness across 40,430 Quora QQP pairs, 63,796 LM Arena prompts, 2,902 adversarial traps, and local ONNX runtimes.",
      },
    ],
  },
  {
    version: "v0.2.0",
    date: "December 14, 2026",
    tag: "Act 1 diagnostics milestone",
    summary:
      "Core forensic engine release introducing TTL cache-cliff analysis, parse-health / schema-drift reporting, and full CLI parity across Claude Code, Codex, and Antigravity.",
    items: [
      {
        title: "TTL cache-break classification",
        detail:
          "Distinguishes idle TTL expirations from mid-session prompt or tool mutations on warm (>=20k token) contexts.",
      },
      {
        title: "Parse-health & schema-drift diagnostics",
        detail:
          "Explicitly surfaces malformed JSONL records and upstream log schema shifts instead of silently dropping events.",
      },
      {
        title: "Documentation & SEO/AEO site launch",
        detail:
          "Published full /docs reference (diagnostics, CLI, shadow mode, privacy, FAQ) and interactive /benchmarks explorer.",
      },
    ],
  },
];

export default function ChangelogPage() {
  return (
    <div className="flex min-h-svh flex-col bg-paper text-ink">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-paper"
      >
        Skip to content
      </a>

      <SiteHeader ctaHref="/#quickstart" />

      <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-5 py-14 sm:px-8 sm:py-20">
        <div className="flex flex-col justify-between gap-6 border-b border-rule pb-12 sm:flex-row sm:items-end">
          <div className="max-w-2xl">
            <h1 className="text-[clamp(2.4rem,5.8vw,4.4rem)] font-semibold leading-[0.98] tracking-[-0.045em] text-ink">
              Changelog
            </h1>
            <p className="mt-4 text-[17px] leading-relaxed text-muted sm:text-[18px]">
              Notable releases and forensic improvements to{" "}
              <code className="font-mono text-[15px] text-ink">@inferencache/cache</code> and{" "}
              <code className="font-mono text-[15px] text-ink">@inferencache/bench</code>.
            </p>
          </div>
          <a
            href={`${GITHUB_URL}/releases`}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-quiet h-10 self-start px-4 text-[14px] sm:self-end"
          >
            <span>GitHub Releases</span>
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </a>
        </div>

        <div className="divide-y divide-rule">
          {RELEASES.map((release) => (
            <article
              key={release.version}
              className="grid gap-8 py-12 sm:py-16 md:grid-cols-[240px_minmax(0,1fr)] md:gap-12"
            >
              <div className="md:sticky md:top-24 md:self-start">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[15px] font-semibold text-ink">
                    {release.version}
                  </span>
                  <span className="whitespace-nowrap rounded-full bg-wash px-2.5 py-0.5 font-mono text-[11px] text-muted ring-1 ring-rule">
                    {release.tag}
                  </span>
                </div>
                <p className="mt-2 text-[13.5px] text-faint">{release.date}</p>
              </div>

              <div>
                <p className="max-w-2xl text-[16.5px] leading-relaxed text-ink">
                  {release.summary}
                </p>

                <div className="ic-bento-frame mt-8 grid grid-cols-1 gap-px sm:grid-cols-2">
                  {release.items.map((item) => (
                    <div key={item.title} className="bg-paper p-5 sm:p-6">
                      <h2 className="text-[15.5px] font-semibold tracking-[-0.015em] text-ink">
                        {item.title}
                      </h2>
                      <p className="mt-1.5 text-[14px] leading-relaxed text-muted">
                        {item.detail}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </article>
          ))}
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}

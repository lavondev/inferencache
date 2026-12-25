import type { Metadata } from "next";
import Link from "next/link";
import { ArchitectureBento } from "@/components/ArchitectureBento";
import { CopyNpxButton } from "@/components/CopyNpxButton";
import { ForensicsBento } from "@/components/ForensicsBento";
import { AgentMarks, HeroAuditRun } from "@/components/HeroAuditRun";
import { BrandGlyph } from "@/components/Logo";
import { QuickstartShowcase } from "@/components/QuickstartShowcase";
import { SiteFooter } from "@/components/SiteFooter";
import { Glossary } from "@/components/Glossary";
import { SessionSkyline } from "@/components/SessionSkyline";
import { SiteHeader } from "@/components/SiteHeader";
import { WasteMap } from "@/components/WasteMap";
import SlideTextButton from "@/components/kokonutui/slide-text-button";

const PAGE_TITLE = "Inferencache — Local Coding-Agent Forensics for Claude Code, Codex & Antigravity";
const PAGE_DESCRIPTION =
  "Zero-dependency, read-only local forensics for Claude Code, Codex, and Antigravity transcripts. Diagnose 5m/1h TTL cache breaks, non-cache fresh-work burn, unused MCP schemas, jumbo payloads, and retry spirals with zero hooks or proxy.";

export const metadata: Metadata = {
  title: { absolute: PAGE_TITLE },
  description: PAGE_DESCRIPTION,
  openGraph: {
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
  },
  twitter: {
    card: "summary_large_image",
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
  },
};

const SOFTWARE_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Inferencache",
  applicationCategory: "DeveloperApplication",
  operatingSystem: "macOS, Linux, Windows",
  license: "https://www.apache.org/licenses/LICENSE-2.0",
  isAccessibleForFree: true,
  offers: {
    "@type": "Offer",
    price: "0",
    priceCurrency: "USD",
  },
  url: "https://inferencache.com",
  codeRepository: "https://github.com/lavondev/inferencache",
  description: PAGE_DESCRIPTION,
};

export default function Home() {
  return (
    <div className="flex min-h-svh flex-col bg-paper text-ink">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(SOFTWARE_JSON_LD).replace(/</g, "\\u003c"),
        }}
      />

      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-paper"
      >
        Skip to content
      </a>

      <SiteHeader ctaHref="#quickstart" />

      <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-5 sm:px-8">
        {/* ===================================================================
            HERO — headline on the left, a replayed example audit on the right
           =================================================================== */}
        <section
          aria-label="Hero"
          className="ic-screen grid items-center gap-12 pt-12 pb-16 sm:pt-16 sm:pb-24 lg:grid-cols-2 lg:content-center lg:gap-16"
        >
          <div className="@container min-w-0">
            <p className="text-[15px] tracking-[-0.01em] text-muted">Local forensics for coding agents.</p>
            {/* One sentence a line. The longer one is about 7.9 times the font size wide, so 12% of the column always fits it. */}
            <h1 className="mt-5 text-[clamp(2rem,12cqi,4.4rem)] font-semibold leading-[0.98] tracking-[-0.05em] text-ink">
              <span className="block whitespace-nowrap">Examine your logs.</span>
              <span className="block whitespace-nowrap">
                Locate <span className="text-accent">the waste.</span>
              </span>
            </h1>

            <p className="mt-6 max-w-[46ch] text-[17px] leading-relaxed text-pretty text-muted sm:text-[18px]">
              For developers who use Claude Code, Codex, or Antigravity and want to know where their tokens
              and quota go. It reads the logs already on your machine, read-only, with no hooks and no proxy.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-2.5">
              <CopyNpxButton
                label="Copy npx command"
                copiedLabel="Copied npx command"
                variant="primary"
              />
              <SlideTextButton
                href="/docs"
                text="Read docs"
                hoverText="Quickstart"
                variant="ghost"
                animateIn={false}
              />
            </div>

            <div className="mt-10 flex flex-wrap items-center gap-x-5 gap-y-3 text-[14px] text-muted">
              <div className="flex items-center gap-3">
                <AgentMarks />
                <span>Claude Code, Codex, Antigravity</span>
              </div>
              <span aria-hidden="true" className="hidden h-4 w-px bg-rule sm:block" />
              <span>
                <span className="font-medium text-ink tabular-nums">0</span> runtime dependencies
              </span>
            </div>
          </div>

          <div className="min-w-0">
            <HeroAuditRun />
            <p className="mt-3 px-1 text-[12.5px] leading-relaxed text-faint">
              Example figures. Dollar amounts are API-equivalent: what the tokens would cost at the providers&rsquo;
              list prices. On a flat subscription they aren&rsquo;t your bill; they show what is eating your quota.
            </p>
          </div>
        </section>

        {/* ===================================================================
            SECTION 1 — Waste map, 2+2 bento grid (Kokonut UI powered), session skyline
           =================================================================== */}
        <WasteMap />
        <ForensicsBento />
        <SessionSkyline />
        <Glossary />

        {/* ===================================================================
            SECTION 2 — 30-Second Quickstart (SmoothTab + AITerminal)
           =================================================================== */}
        <QuickstartShowcase />

        {/* ===================================================================
            SECTION 3 — 2x2 Architecture & Privacy Bento (AIAgentLanes)
           =================================================================== */}
        <ArchitectureBento />

        {/* ===================================================================
            SECTION 4 — Fleet-style Final CTA Card
           =================================================================== */}
        <section aria-labelledby="final-cta-heading" className="ic-screen lg:flex lg:flex-col lg:justify-center pt-10 pb-8 sm:pt-16">
          <div className="grid items-center gap-10 rounded-[28px] bg-card p-8 ring-1 ring-rule sm:p-12 md:grid-cols-[1fr_auto]">
            <div>
              <h2
                id="final-cta-heading"
                className="text-[clamp(2rem,4.6vw,3.4rem)] font-semibold leading-[1] tracking-[-0.045em] text-balance text-ink"
              >
                Audit your agents
                <br />
                in one command.
              </h2>
              <p className="mt-4 max-w-[44ch] text-[16px] leading-relaxed text-muted">
                Apache-2.0 open source. Runs straight from npx on Node 20+ with zero telemetry,
                zero proxy, and zero external dependencies.
              </p>
              <div className="mt-7 flex flex-wrap items-center gap-2.5">
                <CopyNpxButton
                  label="Copy npx command"
                  copiedLabel="Copied command"
                  variant="primary"
                />
                <Link href="/features" className="btn-quiet h-11 px-5 text-[15px]">
                  Explore all features
                </Link>
              </div>
              <p className="mt-4 font-mono text-[12px] text-faint">
                macOS · Linux · Windows · Node &gt;= 20
              </p>
            </div>

            <div className="flex flex-col items-start gap-3 md:items-center">
              <div className="flex size-28 items-center justify-center rounded-[28px] shadow-[0_20px_42px_-16px_rgba(0,0,0,0.55)] sm:size-32">
                <BrandGlyph className="size-28 sm:size-32" />
              </div>
              <p className="font-mono text-[12px] text-faint">v0.4.1 · Apache-2.0</p>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}

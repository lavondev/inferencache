import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { AgentMarks, HeroAuditRun } from "@/components/HeroAuditRun";
import { RunCommand } from "@/components/RunCommand";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";
import { GITHUB_URL } from "@/lib/links";

const PAGE_TITLE = "Inferencache — See what’s eating your Claude Code, Codex & Antigravity limits";
const PAGE_DESCRIPTION =
  "A free, open-source tool that reads the logs Claude Code, Codex and Antigravity already keep on your computer, shows where your tokens were wasted, and tells you how to fix it. One command, no account, nothing uploaded.";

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

const LEAKS = [
  {
    title: "Coming back after a break",
    what: "Your agent’s provider keeps the conversation ready for a short while, often five minutes. Pause for longer and your next message sends all of it again at full price.",
    fix: "Compact the conversation before a long break, or start a new one after it.",
  },
  {
    title: "Failing the same way again",
    what: "A command fails, the agent tries it again, and every attempt uses more tokens.",
    fix: "Paste the suggested rule into CLAUDE.md or AGENTS.md so your agent stops repeating it.",
  },
  {
    title: "Tools you never use",
    what: "Each tool server (MCP) you connect can add its instructions to every session, even if you never call it. Claude Code’s logs show which ones.",
    fix: "Turn off the servers on the list.",
  },
] as const;

const QUESTIONS = [
  {
    q: "Does anything leave my computer?",
    a: "No. npx downloads the tool from npm, and from then on it makes no network calls. Your code, prompts and logs stay where they are.",
  },
  {
    q: "Can it break or slow down my agent?",
    a: "No. It only reads the logs your agent has already written. It never changes them and never sits between you and your agent.",
  },
  {
    q: "What does it cost?",
    a: "Nothing. It’s free and open source under Apache-2.0, and there’s no account to create.",
  },
  {
    q: "Are the dollar amounts my bill?",
    a: "Not on a monthly plan. They show what the tokens would cost at API prices, so you can see what uses up your limit fastest. If you pay per token, they’re close to your bill.",
  },
] as const;

const H2 = "text-[clamp(1.95rem,4.2vw,3.25rem)] font-semibold leading-[1.02] tracking-[-0.04em] text-balance text-ink";
const SECTION = "ic-screen py-16 sm:py-24 lg:flex lg:flex-col lg:justify-center";
const TEXT_LINK = "font-medium text-ink underline decoration-rule underline-offset-4 transition-colors hover:decoration-ink";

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
        <section
          aria-label="Introduction"
          className="ic-screen grid items-center gap-12 pt-10 pb-16 sm:pt-16 sm:pb-24 lg:grid-cols-2 lg:content-center lg:gap-16"
        >
          <div className="min-w-0">
            <h1 className="text-[clamp(2.5rem,6vw,4.25rem)] font-semibold leading-[1] tracking-[-0.05em] text-balance text-ink">
              See what&rsquo;s eating your <span className="text-accent">usage limit.</span>
            </h1>

            <p className="mt-6 max-w-[46ch] text-[17px] leading-relaxed text-pretty text-muted sm:text-[18px]">
              Inferencache reads the logs your coding agent already keeps on your computer. It shows you where
              tokens were wasted, and how to stop it.
            </p>

            <RunCommand placement="hero" className="mt-8" />
            <p className="mt-3 text-[14px] leading-relaxed text-muted">
              Paste it into your computer&rsquo;s terminal. You need{" "}
              <a href="https://nodejs.org/" target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>
                Node.js
              </a>{" "}
              20 or newer. Free, with no account.
            </p>

            <div className="mt-8 flex items-center gap-3 text-[14px] text-muted">
              <AgentMarks />
              <span>Works with Claude Code, Codex and Antigravity</span>
            </div>
          </div>

          <div className="min-w-0">
            <HeroAuditRun />
            <p className="mt-3 px-1 text-[13px] leading-relaxed text-muted">
              Example numbers. Dollars are what the tokens would cost at API prices, not your monthly bill.
            </p>
          </div>
        </section>

        <section aria-labelledby="leaks-heading" className={SECTION}>
          <h2 id="leaks-heading" className={H2}>
            Three ways tokens get wasted
          </h2>
          <ul className="mt-10 divide-y divide-rule border-y border-rule sm:mt-12">
            {LEAKS.map(({ title, what, fix }) => (
              <li key={title} className="grid gap-x-10 gap-y-3 py-7 md:grid-cols-[1fr_1.4fr_1.1fr] md:py-9">
                <h3 className="text-[20px] font-semibold leading-snug tracking-[-0.025em] text-ink">{title}</h3>
                <p className="text-[16px] leading-relaxed text-muted">{what}</p>
                <p className="text-[16px] leading-relaxed text-ink">
                  <span className="font-semibold">Fix: </span>
                  {fix}
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-6 text-[15px] text-muted">
            It checks for more than these.{" "}
            <Link href="/features" className={TEXT_LINK}>
              See everything it finds
            </Link>
          </p>
        </section>

        <section id="quickstart" aria-labelledby="quickstart-heading" className={SECTION}>
          <div className="grid gap-x-16 gap-y-8 lg:grid-cols-2">
            <div>
              <h2 id="quickstart-heading" className={H2}>
                Run one command, get a report
              </h2>
              <RunCommand placement="quickstart" className="mt-7" />
            </div>
            <ol className="divide-y divide-rule border-y border-rule text-[16px] leading-relaxed text-muted lg:self-end">
              <li className="py-3.5">
                <span className="font-medium text-ink">Paste the command</span> into your terminal. There&rsquo;s
                nothing to set up.
              </li>
              <li className="py-3.5">
                <span className="font-medium text-ink">Your report opens</span> in the browser, with the costliest
                problems first.
              </li>
              <li className="py-3.5">
                <span className="font-medium text-ink">Make the top fix.</span> Press Ctrl+C in the terminal when
                you&rsquo;re done.
              </li>
            </ol>
          </div>

          <figure className="mt-10">
            <div className="overflow-hidden rounded-2xl ring-1 ring-rule">
              {/* The full table is unreadable at phone width, so phones get the chart of causes alone. */}
              <Image
                src="/images/dashboard-summary.png"
                alt="The report: 12.1M tokens went to waste out of 275M in 30 days, a table of tokens per agent over time, and a ring showing that most of the waste came from pauses longer than five minutes."
                width={1518}
                height={515}
                sizes="(min-width: 1152px) 1088px, 100vw"
                className="hidden h-auto w-full sm:block"
              />
              <Image
                src="/images/dashboard-causes.png"
                alt="Part of the report: most of the waste, 8.6M tokens, came from pauses longer than five minutes, then failed calls and missed caches."
                width={398}
                height={515}
                sizes="100vw"
                className="h-auto w-full sm:hidden"
              />
            </div>
            <figcaption className="mt-3 px-1 text-[13px] text-muted">The report, shown with sample data.</figcaption>
          </figure>
        </section>

        <section aria-labelledby="questions-heading" className={SECTION}>
          <h2 id="questions-heading" className={H2}>
            Before you run it
          </h2>
          <dl className="mt-10 grid gap-x-16 gap-y-9 sm:mt-12 md:grid-cols-2">
            {QUESTIONS.map(({ q, a }) => (
              <div key={q}>
                <dt className="text-[18px] font-semibold tracking-[-0.02em] text-ink">{q}</dt>
                <dd className="mt-2 max-w-[56ch] text-[16px] leading-relaxed text-muted">{a}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-10 flex flex-wrap gap-x-6 gap-y-3 border-t border-rule pt-6 text-[15px]">
            <Link href="/docs" className={TEXT_LINK}>
              Read the docs
            </Link>
            <Link href="/docs/privacy" className={TEXT_LINK}>
              How it protects your data
            </Link>
            <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>
              Check the code on GitHub
            </a>
          </p>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}

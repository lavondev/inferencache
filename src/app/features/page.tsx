import type { Metadata } from "next";
import Link from "next/link";
import { CopyNpxButton } from "@/components/CopyNpxButton";
import { FeaturesCatalog } from "@/components/FeaturesCatalog";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";
import { FEATURES, FEATURES_CATALOG_VERSION, FEATURES_LAST_UPDATED } from "@/data/features";

export const metadata: Metadata = {
  title: "Features",
  alternates: { canonical: "/features" },
  description:
    "Every capability in the Apache-2.0 Inferencache open core: TTL cache-break forensics, fresh vs. cache-read splits, unused MCP schema tax, payload bloat, retry spirals, subagent routing, the local dashboard and CLI, and semantic-cache benchmarks.",
};

export default function FeaturesPage() {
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
        <section className="max-w-3xl">
          <h1 className="text-[clamp(2.4rem,5.8vw,4.4rem)] font-semibold leading-[0.98] tracking-[-0.045em] text-balance text-ink">
            Everything in Inferencache.
          </h1>
          <p className="mt-5 max-w-[56ch] text-[17px] leading-relaxed text-muted sm:text-[18px]">
            Every capability in the Apache-2.0 open-core release: what it does, why it&apos;s useful,
            and the technical details when you want them.
          </p>
          <p className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12px] text-faint">
            <span>
              Open core · {FEATURES_CATALOG_VERSION} · Updated {FEATURES_LAST_UPDATED}
            </span>
            <span aria-hidden="true">·</span>
            <span>{FEATURES.length} features</span>
            <span aria-hidden="true">·</span>
            <Link href="/changelog" className="text-muted underline-offset-4 transition-colors hover:text-ink hover:underline">
              Changelog →
            </Link>
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-2.5">
            <CopyNpxButton label="Copy npx command" placement="features" />
            <Link href="/docs" className="btn-quiet h-11 px-5 text-[15px]">
              Read the docs
            </Link>
          </div>
        </section>

        <FeaturesCatalog />
      </main>

      <SiteFooter />
    </div>
  );
}

import type { Metadata } from "next";
import { BenchmarkExplorer } from "@/components/BenchmarkExplorer";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";

export const metadata: Metadata = {
  title: "Benchmarks",
  alternates: { canonical: "/benchmarks" },
  description:
    "Open-source R&D research and reproducible benchmarks from packages/bench demonstrating why naive cosine-similarity semantic caches fail on negations, numbers, and stateful prompts.",
};

export default function BenchmarksPage() {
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
        <div className="max-w-3xl">
          <h1 className="text-[clamp(2.4rem,5.8vw,4.4rem)] font-semibold leading-[0.98] tracking-[-0.045em] text-balance text-ink">
            Open-source R&amp;D
            <br />
            benchmarks.
          </h1>
          <p className="mt-5 max-w-[56ch] text-[16.5px] leading-relaxed text-pretty text-muted sm:text-[17.5px]">
            Why doesn&apos;t Inferencache put a semantic cache in front of your coding agents? We built an open R&amp;D
            harness (<code className="font-mono text-[14px] text-ink">packages/bench</code>) across 40,430 Quora QQP
            pairs, 63,796 LM Arena prompts, 2,902 adversarial traps, and local ONNX runtimes—demonstrating why naive
            cosine-similarity caches fail on negations, numbers, and stateful context.
          </p>
        </div>

        <div className="mt-12">
          <BenchmarkExplorer />
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}

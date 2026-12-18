"use client";

import { CheckCircle, ShieldWarning } from "@phosphor-icons/react";
import Link from "next/link";
import { useRef, useState } from "react";

interface ExampleItem {
  id: string;
  tag: string;
  savedQuestion: string;
  asked: string;
  cosineNote: string;
  normalCacheDoes: string;
  outcome: "Would send to model" | "Would serve from cache";
  inferencacheDoes: string;
  whyItMatters: string;
  tone: "alert" | "ok";
}

const EXAMPLES: readonly ExampleItem[] = [
  {
    id: "negation",
    tag: "Opposite meaning",
    savedQuestion: "Can I cancel my plan?",
    asked: "Can't I cancel my plan?",
    cosineNote: "cos 0.94",
    normalCacheDoes:
      "Scores 0.94 similarity and returns the affirmative answer, missing the negation.",
    outcome: "Would send to model",
    inferencacheDoes:
      "A cross-encoder verifier flags the polarity flip so the request forwards directly to your provider.",
    whyItMatters: "Cosine similarity clusters near-identical phrasing even when one word flips intent.",
    tone: "alert",
  },
  {
    id: "numbers",
    tag: "Different number",
    savedQuestion: "What's the refund window after 7 days?",
    asked: "What's the refund window after 30 days?",
    cosineNote: "cos 0.96",
    normalCacheDoes:
      "Scores 0.96 similarity and returns the 7-day policy to a user asking about day 30.",
    outcome: "Would send to model",
    inferencacheDoes:
      "The numeric discrepancy fails verification so the live model answers the 30-day policy.",
    whyItMatters: "Numbers, dates, versions, and dollar amounts are invisible to plain sentence embeddings.",
    tone: "alert",
  },
  {
    id: "direction",
    tag: "Reversed direction",
    savedQuestion: "Wire transfer fees from Mexico to the US?",
    asked: "Wire transfer fees from the US to Mexico?",
    cosineNote: "cos 0.98",
    normalCacheDoes:
      "Same vocabulary in reverse order scores 0.98 and serves the opposite corridor's fee schedule.",
    outcome: "Would send to model",
    inferencacheDoes:
      "Bidirectional equivalence checks catch the role reversal and route upstream.",
    whyItMatters: "Bag-of-meaning embeddings treat A-to-B and B-to-A as almost identical vectors.",
    tone: "alert",
  },
  {
    id: "paraphrase",
    tag: "Valid paraphrase",
    savedQuestion: "Can I cancel my plan?",
    asked: "How do I cancel my subscription?",
    cosineNote: "verifier 0.99",
    normalCacheDoes:
      "Returns the match, with no confidence guarantee or background drift measurement.",
    outcome: "Would serve from cache",
    inferencacheDoes:
      "Confirms matching model, instructions, and meaning before serving a cached reply and logging spot-check accuracy.",
    whyItMatters: "Only verified paraphrases qualify—shadow mode measures your traffic before any live cache is turned on.",
    tone: "ok",
  },
];

export function LiveExamplePanel() {
  const [selectedId, setSelectedId] = useState<string>(EXAMPLES[0].id);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIdx = Math.max(
    0,
    EXAMPLES.findIndex((e) => e.id === selectedId),
  );
  const active = EXAMPLES[activeIdx] ?? EXAMPLES[0];

  function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = (index + 1) % EXAMPLES.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = (index - 1 + EXAMPLES.length) % EXAMPLES.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = EXAMPLES.length - 1;
    if (nextIndex === -1) return;

    event.preventDefault();
    setSelectedId(EXAMPLES[nextIndex].id);
    tabRefs.current[nextIndex]?.focus();
  }

  return (
    <div className="ic-panel overflow-hidden">
      {/* Selector Row */}
      <div className="border-b border-line p-5 sm:px-6 sm:py-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[15.5px] font-semibold tracking-[-0.02em] text-ink">
            Verification gate design (Roadmap R&amp;D)
          </h3>
          <span className="font-mono text-[11.5px] tabular-nums text-ink-3">
            3 traps blocked, 1 verified reuse
          </span>
        </div>

        <div
          role="tablist"
          aria-label="Sample production API prompts"
          className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4"
        >
          {EXAMPLES.map((item, idx) => {
            const isSelected = item.id === active.id;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`example-tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-controls={`example-panel-${item.id}`}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => setSelectedId(item.id)}
                onKeyDown={(e) => handleKeyDown(e, idx)}
                className={`flex min-w-0 cursor-pointer flex-col justify-between gap-2.5 rounded-[8px] border px-3.5 py-3 text-left transition-colors duration-150 ${
                  isSelected
                    ? "border-line-active bg-surface-2"
                    : "border-line bg-code-bg hover:border-line-strong hover:bg-surface-hover"
                }`}
              >
                <div className="ic-hang-quote line-clamp-2 text-[13px] font-medium leading-[1.35] text-ink">
                  &ldquo;{item.asked}&rdquo;
                </div>
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="text-ink-3">{item.tag}</span>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono ${
                      item.tone === "alert" ? "text-sig-alert" : "text-sig-ok"
                    }`}
                  >
                    {item.tone === "alert" ? (
                      <ShieldWarning className="h-3.5 w-3.5 shrink-0" weight="bold" aria-hidden="true" />
                    ) : (
                      <CheckCircle className="h-3.5 w-3.5 shrink-0" weight="bold" aria-hidden="true" />
                    )}
                    <span>{item.outcome === "Would send to model" ? "Would block" : "Would verify"}</span>
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Flat 3-Column Comparison (Zero Nested Cards) */}
      <div
        key={active.id}
        id={`example-panel-${active.id}`}
        role="tabpanel"
        aria-labelledby={`example-tab-${active.id}`}
        className="soft-swap grid lg:grid-cols-3"
      >
        <div className="border-b border-line bg-code-bg p-5 sm:p-6 lg:border-r lg:border-b-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-ink-3">Prompt pair</span>
            <span className="font-mono text-[11.5px] tabular-nums text-ink-2">{active.cosineNote}</span>
          </div>

          <div className="mt-4 divide-y divide-line border-t border-line text-[13.5px]">
            <div className="py-3">
              <div className="text-[11.5px] text-ink-3">Already saved</div>
              <div className="ic-hang-quote mt-1 font-medium text-ink-2">&ldquo;{active.savedQuestion}&rdquo;</div>
            </div>
            <div className="pt-3">
              <div className="text-[11.5px] text-ink-3">Just asked</div>
              <div className="ic-hang-quote mt-1 font-medium text-ink">&ldquo;{active.asked}&rdquo;</div>
            </div>
          </div>
        </div>

        <div className="border-b border-line p-5 sm:p-6 lg:border-r lg:border-b-0">
          <div className="text-[12px] font-medium text-ink-3">Naive cosine cache</div>
          <p className="mt-3 text-[13.5px] leading-[1.65] text-ink-2">{active.normalCacheDoes}</p>
        </div>

        <div className="flex flex-col justify-between p-5 sm:p-6">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="text-[12px] font-medium text-ink">Planned verifier gate</span>
              <span
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-mono text-[11.5px] ${
                  active.tone === "alert" ? "text-sig-alert" : "text-sig-ok"
                }`}
              >
                {active.tone === "alert" ? (
                  <ShieldWarning className="h-3.5 w-3.5 shrink-0" weight="bold" aria-hidden="true" />
                ) : (
                  <CheckCircle className="h-3.5 w-3.5 shrink-0" weight="bold" aria-hidden="true" />
                )}
                <span>{active.outcome}</span>
              </span>
            </div>
            <p className="mt-3 text-[13.5px] leading-[1.65] text-ink">{active.inferencacheDoes}</p>
          </div>

          <div className="mt-5 border-t border-line pt-4">
            <p className="text-[12px] leading-relaxed text-ink-3">{active.whyItMatters}</p>
            <Link
              href="/benchmarks"
              className="mt-2.5 inline-block text-[12.5px] font-medium text-ink underline-offset-4 transition-colors hover:text-accent hover:underline"
            >
              See technical benchmarks
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

"use client";

import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import { FeatureDetailsPopover } from "@/components/FeatureDetailsPopover";
import { SegmentedControl, type SegOption } from "@/components/ui/InferencacheUI";
import {
  FEATURE_CATEGORIES,
  FEATURES,
  type FeatureCategoryId,
  type FeatureItem,
} from "@/data/features";

type Filter = "all" | FeatureCategoryId;

const FILTER_OPTIONS: readonly SegOption<Filter>[] = [
  { id: "all", label: "All" },
  ...FEATURE_CATEGORIES.map((c) => ({ id: c.id, label: c.label })),
];

const CATEGORY_LABEL = new Map(FEATURE_CATEGORIES.map((c) => [c.id, c.label]));
const ID_PREFIX = "features";

export function FeaturesCatalog() {
  const [filter, setFilter] = useState<Filter>("all");
  const [activeId, setActiveId] = useState<string | null>(null);

  const visible = useMemo(
    () => (filter === "all" ? FEATURES : FEATURES.filter((f) => f.category === filter)),
    [filter],
  );

  const onOpen = useCallback((id: string) => setActiveId(id), []);
  const onClose = useCallback((id: string) => setActiveId((cur) => (cur === id ? null : cur)), []);

  return (
    <section aria-labelledby="catalog-heading" className="mt-14 sm:mt-16">
      <h2 id="catalog-heading" className="sr-only">
        Feature catalog
      </h2>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          options={FILTER_OPTIONS}
          value={filter}
          onChange={(id) => {
            setFilter(id);
            setActiveId(null);
          }}
          ariaLabel="Filter features by category"
          idPrefix={ID_PREFIX}
        />
        <p className="font-mono text-[12px] text-faint" aria-live="polite">
          Showing {visible.length} of {FEATURES.length}
        </p>
      </div>

      <div
        id={`${ID_PREFIX}-panel-${filter}`}
        role="tabpanel"
        aria-labelledby={`${ID_PREFIX}-tab-${filter}`}
        className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2"
      >
        {visible.map((item) => (
          <FeatureCard
            key={item.id}
            item={item}
            active={activeId === item.id}
            onOpen={onOpen}
            onClose={onClose}
          />
        ))}
      </div>
    </section>
  );
}

function FeatureCard({
  item,
  active,
  onOpen,
  onClose,
}: {
  item: FeatureItem;
  active: boolean;
  onOpen: (id: string) => void;
  onClose: (id: string) => void;
}) {
  const headingId = `feature-${item.id}`;
  return (
    <article
      aria-labelledby={headingId}
      className="flex flex-col rounded-[20px] border border-rule bg-card/65 p-6 transition-colors duration-150 hover:border-line-strong sm:p-7"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="size-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: item.accent }}
            aria-hidden="true"
          />
          <span className="truncate font-mono text-[11.5px] text-faint">
            {CATEGORY_LABEL.get(item.category)}
          </span>
          {item.badge && (
            <span className="rounded-full border border-rule px-2 py-px font-mono text-[10.5px] text-muted">
              {item.badge}
            </span>
          )}
        </div>
        <FeatureDetailsPopover item={item} active={active} onOpen={onOpen} onClose={onClose} />
      </div>

      <h3
        id={headingId}
        className="mt-4 text-[18px] font-semibold leading-snug tracking-[-0.02em] text-ink"
      >
        {item.title}
      </h3>
      <p className="mt-2 text-[14.5px] leading-relaxed text-ink/85">{item.whatItDoes}</p>

      <div className="mt-4 border-t border-rule pt-3.5">
        <p className="font-mono text-[11px] uppercase tracking-[0.06em] text-faint">Useful for</p>
        <p className="mt-1 text-[14px] leading-relaxed text-muted">{item.usefulFor}</p>
      </div>

      {item.docsHref && (
        <Link
          href={item.docsHref}
          className="mt-auto inline-flex w-fit items-center gap-1 pt-4 text-[13px] font-medium text-muted transition-colors hover:text-ink"
        >
          {item.docsLabel ?? "Read docs"}
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </Link>
      )}
    </article>
  );
}

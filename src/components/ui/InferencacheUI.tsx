"use client";

import { useRef } from "react";

/** Classic Circle iC Inferencache mark: white C arc completed by a coral curved i */
export function BrandMark({
  className = "h-5 w-5",
}: {
  className?: string;
}) {
  return (
    <svg viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
      <rect
        x="0.75"
        y="0.75"
        width="30.5"
        height="30.5"
        rx="8"
        className="fill-[#141413] stroke-[#141413]/20 dark:fill-[#181817] dark:stroke-[#efefea]/16"
        strokeWidth="1.25"
      />
      <path
        d="M 19.95 24.09 A 9 9 0 1 1 19.95 7.91"
        stroke="#efefea"
        strokeWidth="3.6"
        strokeLinecap="round"
      />
      <circle cx="23.79" cy="11.5" r="1.95" fill="#eb6a63" />
      <path
        d="M 24.99 16.31 A 9 9 0 0 1 23.79 20.5"
        stroke="#eb6a63"
        strokeWidth="3.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export interface SegOption<T extends string> {
  id: T;
  label: string;
}

/**
 * Monochrome recessed segmented control with zero scroll-time JS measurements
 * and full WAI-ARIA tablist or radiogroup keyboard navigation (Arrow keys, Home, End).
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = "md",
  mode = "tabs",
  idPrefix,
}: {
  options: readonly SegOption<T>[];
  value: T;
  onChange: (id: T) => void;
  ariaLabel: string;
  size?: "sm" | "md";
  mode?: "tabs" | "radiogroup";
  idPrefix?: string;
}) {
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const isRadio = mode === "radiogroup";

  function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (index + 1) % options.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (index - 1 + options.length) % options.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = options.length - 1;
    }
    if (nextIndex === -1) return;

    event.preventDefault();
    const nextOption = options[nextIndex];
    if (!nextOption) return;
    onChange(nextOption.id);
    const nextBtn = btnRefs.current[nextIndex];
    nextBtn?.focus();
    nextBtn?.scrollIntoView({ behavior: "auto", block: "nearest", inline: "nearest" });
  }

  const heightCls =
    size === "sm"
      ? "h-8 px-3 text-[12px] [@media(pointer:coarse)]:min-h-[40px]"
      : "h-9 px-3 sm:px-3.5 text-[12.5px] [@media(pointer:coarse)]:min-h-[42px]";

  return (
    <div
      role={isRadio ? "radiogroup" : "tablist"}
      aria-label={ariaLabel}
      className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-[9px] border border-line bg-code-bg p-1 [scrollbar-width:none]"
    >
      {options.map((opt, idx) => {
        const active = opt.id === value;
        const tabId = !isRadio && idPrefix ? `${idPrefix}-tab-${opt.id}` : undefined;
        const panelId = !isRadio && idPrefix ? `${idPrefix}-panel-${opt.id}` : undefined;
        return (
          <button
            key={opt.id}
            ref={(el) => {
              btnRefs.current[idx] = el;
            }}
            id={tabId}
            type="button"
            role={isRadio ? "radio" : "tab"}
            aria-selected={isRadio ? undefined : active}
            aria-checked={isRadio ? active : undefined}
            aria-controls={panelId}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(opt.id)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
            className={`flex-none shrink-0 cursor-pointer whitespace-nowrap rounded-[6px] border font-medium transition-colors duration-150 ${heightCls} ${
              active
                ? "border-line-strong bg-surface-2 text-ink shadow-[var(--specular)]"
                : "border-transparent text-ink-3 hover:text-ink-2"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

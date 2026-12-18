"use client";

import { ArrowLeft, ArrowRight } from "@phosphor-icons/react";
import Link from "next/link";
import { usePathname } from "next/navigation";

export const DOC_ITEMS = [
  { href: "/docs", label: "Quickstart", short: "Quickstart" },
  { href: "/docs/diagnostics", label: "Local Diagnostics", short: "Diagnostics" },
  { href: "/docs/cli", label: "CLI Reference", short: "CLI" },
  { href: "/docs/privacy", label: "Privacy & Security", short: "Privacy" },
  { href: "/docs/faq", label: "FAQ", short: "FAQ" },
] as const;

export function DocsSidebarNav() {
  const pathname = usePathname();

  return (
    <aside className="hidden w-[200px] shrink-0 lg:block">
      <nav aria-label="Documentation sections" className="sticky top-8 flex flex-col gap-0.5">
        <div className="mb-2 px-2.5 font-mono text-[11px] uppercase tracking-[0.06em] text-ink-3">
          Documentation
        </div>
        {DOC_ITEMS.map((item) => {
          const active = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={`rounded-[7px] px-2.5 py-2 text-[13.5px] transition-colors ${
                active
                  ? "bg-surface-2 font-medium text-ink"
                  : "text-ink-2 hover:bg-surface-hover hover:text-ink"
              }`}
            >
              {item.label}
            </Link>
          );
        })}

        <div className="mt-4 border-t border-line pt-4">
          <div className="mb-2 px-2.5 font-mono text-[11px] uppercase tracking-[0.06em] text-ink-3">
            Reference
          </div>
          <Link
            href="/benchmarks"
            className="block rounded-[7px] px-2.5 py-2 text-[13.5px] text-ink-2 transition-colors hover:bg-surface-hover hover:text-ink"
          >
            Open Benchmarks
          </Link>
          <a
            href="https://github.com/lavondev/inferencache"
            target="_blank"
            rel="noopener noreferrer"
            className="block rounded-[7px] px-2.5 py-2 text-[13.5px] text-ink-2 transition-colors hover:bg-surface-hover hover:text-ink"
          >
            GitHub Repo
          </a>
        </div>
      </nav>
    </aside>
  );
}

export function DocsMobileNav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Documentation sections"
      className="mb-7 -mx-5 flex gap-1.5 overflow-x-auto border-b border-line px-5 pb-3 [scrollbar-width:none] sm:-mx-10 sm:px-10 lg:hidden"
    >
      {DOC_ITEMS.map((item) => {
        const active = pathname === item.href;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={`inline-flex min-h-[40px] shrink-0 items-center whitespace-nowrap rounded-[7px] border px-3 text-[13px] transition-colors ${
              active
                ? "border-line-strong bg-surface-2 font-medium text-ink"
                : "border-transparent bg-code-bg text-ink-2 active:bg-surface-2 active:text-ink"
            }`}
          >
            {item.short}
          </Link>
        );
      })}
    </nav>
  );
}

export function DocsPager() {
  const pathname = usePathname();
  const idx = DOC_ITEMS.findIndex((item) => item.href === pathname);
  if (idx === -1) return null;

  const prev = idx > 0 ? DOC_ITEMS[idx - 1] : null;
  const next = idx < DOC_ITEMS.length - 1 ? DOC_ITEMS[idx + 1] : null;

  return (
    <nav
      aria-label="Documentation pagination"
      className="mt-12 grid grid-cols-1 gap-3 border-t border-line pt-6 sm:grid-cols-2"
    >
      {prev ? (
        <Link
          href={prev.href}
          className="group flex min-h-[56px] flex-col justify-center rounded-[10px] border border-line bg-surface px-4 py-3 transition-colors hover:border-line-strong"
        >
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-3">
            <ArrowLeft className="h-3 w-3" aria-hidden="true" />
            Previous
          </span>
          <span className="mt-1 text-[14px] font-medium text-ink transition-colors group-hover:text-accent">
            {prev.label}
          </span>
        </Link>
      ) : (
        <div className="hidden sm:block" />
      )}

      {next && (
        <Link
          href={next.href}
          className="group flex min-h-[56px] flex-col items-end justify-center rounded-[10px] border border-line bg-surface px-4 py-3 text-right transition-colors hover:border-line-strong"
        >
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-3">
            Next
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </span>
          <span className="mt-1 text-[14px] font-medium text-ink transition-colors group-hover:text-accent">
            {next.label}
          </span>
        </Link>
      )}
    </nav>
  );
}

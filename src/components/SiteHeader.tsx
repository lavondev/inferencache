"use client";

import { ArrowUpRight, Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { GITHUB_URL } from "@/lib/links";
import { cn } from "@/lib/utils";
import { Logo } from "./Logo";
import { ThemeToggle } from "./ThemeToggle";

const INTERNAL_NAV = [
  { href: "/docs", label: "Docs", matchPrefix: "/docs" },
  { href: "/features", label: "Features", matchPrefix: "/features" },
  { href: "/changelog", label: "Changelog", matchPrefix: "/changelog" },
  { href: "/benchmarks", label: "Benchmarks", matchPrefix: "/benchmarks" },
] as const;

export function SiteHeader({ ctaHref = "/#quickstart" }: { ctaHref?: string }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 10);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  return (
    <>
      {menuOpen && (
        <div
          aria-hidden="true"
          onClick={() => setMenuOpen(false)}
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px] md:hidden"
        />
      )}

      <header
        className={cn(
          "sticky top-0 z-50 transition-[background-color,box-shadow,backdrop-filter] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]",
          scrolled
            ? "bg-paper/85 shadow-[0_1px_0_0_var(--rule)] backdrop-blur-md"
            : "bg-paper/0"
        )}
      >
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
          <Link
            href="/"
            onClick={() => setMenuOpen(false)}
            className="shrink-0 rounded-md focus-visible:outline-2"
          >
            <Logo />
          </Link>

          <nav
            className="hidden items-center gap-0.5 md:flex"
            aria-label="Primary navigation"
          >
            {INTERNAL_NAV.map((item) => {
              const active =
                pathname === item.href || pathname.startsWith(`${item.matchPrefix}/`);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "rounded-full px-3.5 py-1.5 text-[14px] whitespace-nowrap transition-colors duration-150",
                    active
                      ? "bg-wash font-medium text-ink"
                      : "text-muted hover:text-ink"
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="group inline-flex items-center gap-1 rounded-full px-3.5 py-1.5 text-[14px] whitespace-nowrap text-muted transition-colors duration-150 hover:text-ink"
            >
              <span>GitHub</span>
              <ArrowUpRight
                className="size-3.5 opacity-60 transition-transform duration-150 group-hover:translate-x-[1px] group-hover:-translate-y-[1px] group-hover:opacity-100"
                aria-hidden="true"
              />
            </a>
          </nav>

          <div className="flex items-center gap-2">
            <ThemeToggle />
            <Link
              href={ctaHref}
              className="btn-primary hidden h-9 px-4 text-[14px] sm:inline-flex"
            >
              Get started
            </Link>
            <button
              type="button"
              aria-label={menuOpen ? "Close menu" : "Open menu"}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
              className="inline-flex size-9 cursor-pointer items-center justify-center rounded-full text-muted transition-colors hover:bg-wash hover:text-ink md:hidden"
            >
              {menuOpen ? (
                <X className="size-5" aria-hidden="true" />
              ) : (
                <Menu className="size-5" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {menuOpen && (
          <nav
            aria-label="Mobile navigation"
            className="menu-drop-in border-t border-rule bg-paper px-5 pt-3 pb-5 shadow-lg md:hidden"
          >
            <div className="flex flex-col gap-1">
              {INTERNAL_NAV.map((item) => {
                const active =
                  pathname === item.href || pathname.startsWith(`${item.matchPrefix}/`);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMenuOpen(false)}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex min-h-[44px] items-center rounded-xl px-3.5 text-[15px] font-medium transition-colors",
                      active ? "bg-wash text-ink" : "text-muted hover:bg-wash hover:text-ink"
                    )}
                  >
                    {item.label}
                  </Link>
                );
              })}
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setMenuOpen(false)}
                className="flex min-h-[44px] items-center justify-between rounded-xl px-3.5 text-[15px] font-medium text-muted transition-colors hover:bg-wash hover:text-ink"
              >
                <span>GitHub</span>
                <ArrowUpRight className="size-4 opacity-60" aria-hidden="true" />
              </a>
            </div>
            <div className="mt-3 border-t border-rule pt-3">
              <Link
                href={ctaHref}
                onClick={() => setMenuOpen(false)}
                className="btn-primary h-11 w-full text-[14.5px]"
              >
                Get started
              </Link>
            </div>
          </nav>
        )}
      </header>
    </>
  );
}

"use client";

import { ArrowUpRight, Info, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FeatureItem } from "@/data/features";

const OPEN_DELAY_MS = 100;
const CLOSE_DELAY_MS = 140;
const MAX_WIDTH = 340;
const EDGE = 16;
const GAP = 8;

type Mode = "hover" | "pinned" | null;

/**
 * Dedicated "Details" trigger plus a portal popover. Mouse hover opens it after a short
 * intent delay; click, tap, Enter or Space pins it open; Escape or an outside press closes it.
 * `active` / `onOpen` / `onClose` let the parent keep only one popover open at a time.
 */
export function FeatureDetailsPopover({
  item,
  active,
  onOpen,
  onClose,
}: {
  item: FeatureItem;
  active: boolean;
  onOpen: (id: string) => void;
  /** Must only clear the active id if it still equals `id`. */
  onClose: (id: string) => void;
}) {
  const [localMode, setMode] = useState<Mode>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popoverId = useId();
  // Another card taking over (active -> false) closes this one without an extra effect.
  const mode: Mode = active ? localMode : null;
  const open = mode !== null;

  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  const show = useCallback(
    (next: Exclude<Mode, null>) => {
      setMode(next);
      onOpen(item.id);
    },
    [item.id, onOpen],
  );

  const close = useCallback(
    (returnFocus = false) => {
      clearTimer();
      setMode(null);
      setPos(null);
      onClose(item.id);
      if (returnFocus) buttonRef.current?.focus();
    },
    [item.id, onClose],
  );

  useEffect(() => clearTimer, []);

  const place = useCallback(() => {
    const btn = buttonRef.current;
    const pop = popRef.current;
    if (!btn || !pop) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(MAX_WIDTH, vw - EDGE * 2);
    const height = pop.offsetHeight;
    const spaceBelow = vh - rect.bottom - GAP - EDGE;
    const spaceAbove = rect.top - GAP - EDGE;
    const above = spaceBelow < height && spaceAbove > spaceBelow;
    const top = above ? Math.max(EDGE, rect.top - GAP - height) : rect.bottom + GAP;
    // Right-align with the trigger, then clamp inside the viewport.
    const left = Math.min(Math.max(EDGE, rect.right - width), vw - width - EDGE);
    setPos({ top, left, width });
  }, []);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (buttonRef.current?.contains(t) || popRef.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(true);
      }
    };
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, place, close]);

  const onEnter = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    clearTimer();
    if (!open) timer.current = setTimeout(() => show("hover"), OPEN_DELAY_MS);
  };

  const onLeave = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    clearTimer();
    if (mode === "pinned") return;
    timer.current = setTimeout(() => close(), CLOSE_DELAY_MS);
  };

  const onClick = (e: React.MouseEvent) => {
    clearTimer();
    if (open && mode === "pinned") {
      close();
      return;
    }
    show("pinned");
    // detail === 0 means Enter/Space: move focus into the dialog so its links are reachable.
    if (e.detail === 0) requestAnimationFrame(() => popRef.current?.focus());
  };

  const onPopBlur = (e: React.FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (!next) return;
    if (popRef.current?.contains(next) || buttonRef.current?.contains(next)) return;
    close();
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={`Details for ${item.title}`}
        onPointerEnter={onEnter}
        onPointerLeave={onLeave}
        onClick={onClick}
        className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors duration-150 [@media(pointer:coarse)]:min-h-[36px] [@media(pointer:coarse)]:px-3 ${
          open
            ? "border-line-strong bg-paper text-ink"
            : "border-rule bg-paper/80 text-muted hover:border-line-strong hover:text-ink"
        }`}
      >
        <Info className="size-3.5" aria-hidden="true" />
        Details
      </button>

      {open &&
        createPortal(
          <div
            ref={popRef}
            id={popoverId}
            role="dialog"
            aria-label={`${item.title} technical details`}
            tabIndex={-1}
            onPointerEnter={onEnter}
            onPointerLeave={onLeave}
            onBlur={onPopBlur}
            style={{
              position: "fixed",
              top: pos?.top ?? 0,
              left: pos?.left ?? 0,
              width: pos?.width ?? MAX_WIDTH,
              visibility: pos ? "visible" : "hidden",
            }}
            className="z-50 rounded-2xl border border-tooltip-border bg-tooltip-bg p-4 text-tooltip-ink shadow-[var(--shadow-panel)] outline-none"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[14px] font-semibold leading-snug tracking-[-0.01em]">{item.title}</p>
                <p className="mt-0.5 font-mono text-[11px] text-tooltip-muted">Since {item.since}</p>
              </div>
              {mode === "pinned" && (
                <button
                  type="button"
                  onClick={() => close(true)}
                  aria-label="Close details"
                  className="-mt-1 -mr-1 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-tooltip-muted transition-colors hover:text-tooltip-ink"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              )}
            </div>

            <p className="mt-3 text-[13px] leading-relaxed text-tooltip-ink-2">{item.details}</p>

            {item.specs && item.specs.length > 0 && (
              <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Specs">
                {item.specs.map((spec) => (
                  <li
                    key={spec}
                    className="rounded-md border border-tooltip-border px-2 py-0.5 font-mono text-[11px] text-tooltip-muted"
                  >
                    {spec}
                  </li>
                ))}
              </ul>
            )}

            {item.docsHref && (
              <Link
                href={item.docsHref}
                className="mt-3.5 inline-flex items-center gap-1 text-[12.5px] font-medium text-tooltip-ink underline underline-offset-4"
              >
                {item.docsLabel ?? "Read docs"}
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </Link>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

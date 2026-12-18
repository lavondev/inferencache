"use client";

import { Check } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const el = document.createElement("textarea");
      el.value = text;
      el.setAttribute("readonly", "");
      el.style.position = "fixed";
      el.style.opacity = "0";
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(el);
      return ok;
    } catch {
      return false;
    }
  }
}

export function CopyCommandPill({
  command = "npx @inferencache/cache dashboard",
  caption,
  className = "",
}: {
  command?: string;
  caption?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    const ok = await copyTextToClipboard(command);
    if (!ok) return;
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className={className}>
      <div
        onClick={handleCopy}
        role="group"
        aria-label={`Terminal command: ${command}`}
        className="ic-lifted group flex min-h-[46px] w-full max-w-[444px] cursor-pointer items-center justify-between gap-2.5 px-3.5 transition-[border-color] duration-150 hover:border-line-strong sm:gap-4 sm:px-4"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto [scrollbar-width:none]">
          <span className="select-none font-mono text-[11.5px] font-semibold text-accent sm:text-[12px]" aria-hidden="true">
            $
          </span>
          <code className="whitespace-nowrap font-mono text-[11.5px] font-normal tracking-[-0.015em] text-ink-2 transition-colors group-hover:text-ink sm:text-[12px]">
            {command}
          </code>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void handleCopy();
          }}
          aria-live="polite"
          aria-label={copied ? `Copied ${command}` : `Copy command: ${command}`}
          className="-mr-1 inline-flex min-h-[40px] min-w-[54px] shrink-0 cursor-pointer items-center justify-end whitespace-nowrap rounded-[5px] px-1.5 text-[12px] font-medium text-ink transition-colors duration-150 group-hover:text-accent [@media(pointer:coarse)]:min-h-[44px]"
        >
          {copied ? (
            <span className="inline-flex items-center gap-1 text-accent">
              <Check className="h-3.5 w-3.5" weight="bold" aria-hidden="true" />
              <span>Copied</span>
            </span>
          ) : (
            <span>Copy</span>
          )}
        </button>
      </div>

      {caption && (
        <p className="mt-2.5 text-[12px] leading-relaxed text-ink-3">
          {caption}
        </p>
      )}
    </div>
  );
}

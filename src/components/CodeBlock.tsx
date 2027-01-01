"use client";

import { Check, Copy } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { trackCopy } from "@/lib/analytics";
import { copyTextToClipboard } from "./CopyCommandPill";

export function CodeBlock({
  code,
  label = "Terminal",
}: {
  code: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    const ok = await copyTextToClipboard(code);
    if (!ok) return;
    trackCopy(code, "docs");
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1600);
  }

  return (
    <div className="ic-well overflow-hidden rounded-[10px]">
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2 text-[11.5px] text-ink-3">
        <span className="font-mono">{label}</span>
        <button
          type="button"
          onClick={handleCopy}
          aria-live="polite"
          className={`-mr-1.5 inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-[12px] font-medium transition-colors [@media(pointer:coarse)]:min-h-[44px] ${
            copied ? "text-accent" : "text-ink-2 hover:bg-surface-hover hover:text-accent"
          }`}
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5" weight="bold" aria-hidden="true" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto px-4 py-3.5 font-mono text-[12px] leading-[1.7] text-ink sm:text-[12.5px]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

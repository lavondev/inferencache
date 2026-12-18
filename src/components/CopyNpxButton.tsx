"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { copyTextToClipboard } from "./CopyCommandPill";

export const DEFAULT_NPX_CMD = "npx @inferencache/cache dashboard --open";

interface CopyNpxButtonProps {
  command?: string;
  label?: string;
  copiedLabel?: string;
  variant?: "primary" | "quiet";
  className?: string;
}

export function CopyNpxButton({
  command = DEFAULT_NPX_CMD,
  label = "Copy npx command",
  copiedLabel = "Copied command",
  variant = "primary",
  className,
}: CopyNpxButtonProps) {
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
    <button
      type="button"
      onClick={handleCopy}
      aria-live="polite"
      title={command}
      className={cn(
        variant === "primary" ? "btn-primary" : "btn-quiet",
        "h-11 px-5 text-[15px]",
        className
      )}
    >
      <span className="relative flex size-4 items-center justify-center">
        <Copy
          aria-hidden="true"
          className={cn(
            "absolute inset-0 size-4 transition-[opacity,transform] duration-150",
            copied && "scale-75 opacity-0"
          )}
        />
        <Check
          aria-hidden="true"
          className={cn(
            "absolute inset-0 size-4 transition-[opacity,transform] duration-150",
            !copied && "scale-75 opacity-0"
          )}
          strokeWidth={2.4}
        />
      </span>
      <span>{copied ? copiedLabel : label}</span>
    </button>
  );
}

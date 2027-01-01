"use client";

import { trackCopy } from "@/lib/analytics";
import { RUN_COMMAND } from "@/lib/command";
import { cn } from "@/lib/utils";
import { CopyNpxButton } from "./CopyNpxButton";
import { SendToComputer } from "./SendToComputer";

/**
 * The command, in full, with a copy button beside it. A phone can't run it, so small and touch screens lead with
 * sending it to a computer instead.
 */
export function RunCommand({ placement, className }: { placement: string; className?: string }) {
  return (
    <div className={cn("w-full max-w-[520px]", className)}>
      <div className="flex items-center gap-3 rounded-2xl bg-card p-2 pl-4 ring-1 ring-rule">
        <code
          onCopy={() => trackCopy(RUN_COMMAND, placement, "selection")}
          className="min-w-0 flex-1 py-2 font-mono text-[12px] leading-relaxed text-ink [overflow-wrap:anywhere] sm:text-[13px]"
        >
          <span aria-hidden="true" className="mr-2 text-faint select-none">
            $
          </span>
          {RUN_COMMAND}
        </code>
        <CopyNpxButton
          label="Copy"
          copiedLabel="Copied"
          placement={placement}
          className="hidden h-10 px-4 text-[14px] sm:pointer-fine:inline-flex"
        />
      </div>
      <div className="mt-3 flex flex-wrap gap-2.5 sm:pointer-fine:hidden">
        <SendToComputer placement={placement} />
        <CopyNpxButton label="Copy" copiedLabel="Copied" variant="quiet" placement={placement} />
      </div>
    </div>
  );
}

"use client";

import { Send } from "lucide-react";
import type { MouseEvent } from "react";
import { trackHandoff } from "@/lib/analytics";
import { HANDOFF_MAILTO, HANDOFF_SUBJECT, HANDOFF_TEXT } from "@/lib/command";
import { cn } from "@/lib/utils";

/**
 * Gets the command from a phone to a computer. It opens the phone's share sheet (AirDrop, Messages, Notes), or an email
 * draft where there is none. It is a plain mailto link underneath, so it works without scripts.
 */
export function SendToComputer({ placement, className }: { placement: string; className?: string }) {
  async function send(event: MouseEvent<HTMLAnchorElement>) {
    if (!navigator.share) {
      trackHandoff(placement, "email");
      return;
    }
    event.preventDefault();
    try {
      await navigator.share({ title: HANDOFF_SUBJECT, text: HANDOFF_TEXT });
      trackHandoff(placement, "share");
    } catch (error) {
      // Closing the share sheet is a choice, not a failure.
      if (error instanceof DOMException && error.name === "AbortError") return;
      trackHandoff(placement, "email");
      window.location.href = HANDOFF_MAILTO;
    }
  }

  return (
    <a href={HANDOFF_MAILTO} onClick={send} className={cn("btn-primary h-11 px-5 text-[15px]", className)}>
      <Send aria-hidden="true" className="size-4" />
      Send to my computer
    </a>
  );
}

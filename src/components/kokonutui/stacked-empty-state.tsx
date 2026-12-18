import { type LucideIcon, PenLine } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface StackedEmptyStateProps {
  /** Drawn on the blue tile of the front card. */
  icon?: LucideIcon;
  title?: string;
  description?: ReactNode;
  /** Buttons, primary first. Leave out for the demo's two. */
  actions?: ReactNode;
  className?: string;
}

const BACK_CARD =
  "absolute top-4 h-[78px] w-[128px] rounded-xl border border-rule bg-wash motion-safe:transition-[rotate,translate] motion-safe:duration-300 motion-safe:ease-out";

const DOT = "size-4 rounded-full bg-wash ring-2 ring-card";

const LINE = "h-2 rounded-full bg-wash";

/**
 * A blank post on top of two others, fanned out like one post going to
 * several accounts. The back cards spread a little further on hover.
 */
function StackedCards({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <div aria-hidden="true" className="relative h-[104px] w-[208px]">
      <div
        className={cn(
          BACK_CARD,
          "left-1 -rotate-6 group-hover/empty:-translate-x-1 group-hover/empty:-rotate-9"
        )}
      />
      <div
        className={cn(
          BACK_CARD,
          "right-1 rotate-6 group-hover/empty:translate-x-1 group-hover/empty:rotate-9"
        )}
      />
      <div className="absolute top-0 left-1/2 flex h-[96px] w-[144px] -translate-x-1/2 flex-col justify-between rounded-xl border border-rule border-dashed bg-card p-3 group-hover/empty:-translate-y-0.5 motion-safe:transition-[translate] motion-safe:duration-300 motion-safe:ease-out">
        <div className="flex items-center justify-between">
          <span className="flex size-8 items-center justify-center rounded-lg bg-ink text-paper">
            <Icon className="size-4" strokeWidth={2.2} />
          </span>
          <span className="flex -space-x-1.5">
            <span className={DOT} />
            <span className={DOT} />
            <span className={DOT} />
          </span>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className={cn(LINE, "w-20")} />
          <span className={cn(LINE, "w-12")} />
        </div>
      </div>
    </div>
  );
}

function DemoActions() {
  return (
    <>
      <button
        className="h-9 rounded-full bg-ink px-4 font-medium text-[13px] text-paper outline-hidden transition-[opacity,scale] duration-150 ease-out hover:opacity-88 focus-visible:outline-2 focus-visible:outline-accent active:scale-[0.98]"
        type="button"
      >
        New post
      </button>
      <button
        className="h-9 rounded-full px-4 font-medium text-[13px] text-ink outline-hidden ring-1 ring-rule transition-[background-color,scale] duration-150 ease-out hover:bg-wash focus-visible:outline-2 focus-visible:outline-accent active:scale-[0.98]"
        type="button"
      >
        Write a draft
      </button>
    </>
  );
}

/** The stacked-card drawing, a title, one line of copy and the actions. */
export default function StackedEmptyState({
  icon = PenLine,
  title = "No posts yet",
  description = "Write one post and send it to every account you connect.",
  actions,
  className,
}: StackedEmptyStateProps) {
  return (
    <div
      className={cn(
        "group/empty flex flex-col items-center justify-center px-4 text-center",
        className
      )}
    >
      <StackedCards icon={icon} />
      <p className="mt-5 font-semibold text-[16px] tracking-[-0.02em] text-ink">
        {title}
      </p>
      <p className="mt-1.5 max-w-md text-balance text-[13.5px] leading-relaxed text-muted">
        {description}
      </p>
      {actions === null ? null : (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          {actions === undefined ? <DemoActions /> : actions}
        </div>
      )}
    </div>
  );
}

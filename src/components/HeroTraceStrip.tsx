import Link from "next/link";

interface HeroSlate {
  id: string;
  href: string;
  title: string;
  stat: string;
  body: string;
  sample: string;
}

const SLATES: readonly HeroSlate[] = [
  {
    id: "slate-idle",
    href: "/docs/diagnostics#idle-cliff",
    title: "Long pauses",
    stat: "$97.48",
    body: "Step away too long and your agent has to reprocess the whole conversation at a much higher price.",
    sample: "Extra cost from 64 restarts",
  },
  {
    id: "slate-mcp",
    href: "/docs/diagnostics#schema-tax",
    title: "Tools you never use",
    stat: "67%",
    body: "Connected tools take up space in every session, even when idle. See which ones to switch off.",
    sample: "Of loaded tools were never used",
  },
  {
    id: "slate-payload",
    href: "/docs/diagnostics#payload-bloat",
    title: "Oversized files",
    stat: "79%",
    body: "Big files and screenshots stay in the conversation and get reread at every step that follows.",
    sample: "Of tool data came from 962 big results",
  },
  {
    id: "slate-routing",
    href: "/docs/diagnostics#wait-routing",
    title: "Repeated mistakes",
    stat: "$25.65",
    body: "Agents can retry the same failing step over and over, or use a pricey model for a simple job.",
    sample: "Spent recovering from errors",
  },
];

export function HeroTraceStrip() {
  return (
    <div className="mx-auto w-full max-w-[1160px] sm:px-10">
      {/*
        Mobile (< sm): native horizontal snap rail with NO mask-image / negative margins
        to avoid Mobile Safari WebKit compositing tile disappearance.
        Tablet (sm): 2x2 grid. Desktop (lg): flush 4-column grid.
      */}
      <div className="flex scroll-px-5 snap-x snap-proximity gap-3 overflow-x-auto px-5 pb-2 [scrollbar-width:none] sm:grid sm:grid-cols-2 sm:gap-3.5 sm:overflow-visible sm:px-0 sm:pb-0 lg:grid-cols-4 lg:gap-4">
        {SLATES.map((slate) => (
          <Link
            key={slate.id}
            href={slate.href}
            className="ic-slate group flex w-[264px] shrink-0 snap-start flex-col justify-between p-4 text-left transition-colors duration-150 hover:border-line-active sm:w-auto sm:p-4"
          >
            <div>
              <div className="text-[13.5px] font-medium tracking-[-0.01em] text-ink">{slate.title}</div>
              <p className="mt-1.5 text-[13px] leading-[1.55] text-ink-2">{slate.body}</p>
            </div>
            <div className="mt-4">
              <div className="text-[21px] font-semibold tracking-[-0.03em] tabular-nums text-ink">{slate.stat}</div>
              <div className="mt-0.5 text-[11.5px] text-ink-3">{slate.sample}</div>
            </div>
          </Link>
        ))}
      </div>
      <p className="mt-3 px-5 text-[11.5px] text-ink-3 sm:px-0">Numbers from a 30-day sample. Yours will differ.</p>
    </div>
  );
}

import { Hourglass, type LucideIcon, Package, Plug, RotateCcw, Snowflake } from "lucide-react";
import { type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AntigravityLogo, ClaudeLogo, CodexLogo } from "@/components/AgentLogos";
import { cn } from "@/lib/utils";
import type { Tool } from "../src/usage";
import type { DiagCategory } from "./model";

// ---- agents --------------------------------------------------------------------------------------------------------

const BRAND_LOGO = { claude: ClaudeLogo, codex: CodexLogo, antigravity: AntigravityLogo } as const;

/** A small mark per agent, in the agent's own colors: the same logos the site uses. `brand={false}` draws it in the text color. */
export function AgentMark({ tool, brand = true, className }: { tool: Tool; brand?: boolean; className?: string }) {
  if (brand) {
    const Logo = BRAND_LOGO[tool];
    return <Logo className={cn("size-[18px] shrink-0", className)} />;
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className={cn("size-[18px] shrink-0", className)}>
      {tool === "claude" &&
        Array.from({ length: 12 }, (_, i) => (
          <path key={i} transform={`rotate(${30 * i + 6} 12 12)`} d={`M10.8 12 11 ${i % 3 === 1 ? 2.4 : 1} 13 .9 13.2 12Z`} />
        ))}
      {tool === "codex" && (
        <g fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.1 16.6c-4-1.5-3-8.2 1.2-9.1C6.8 1.1 16 1.3 18.4 6.8c5.5.4 6 8.9.6 10.3-2.3 5.1-12.3 5.2-14.9-.5Z" />
          <path d="m7.8 9 3.1 3-3.1 3m5.1-.1h3.6" />
        </g>
      )}
      {tool === "antigravity" && (
        <path d="M.8 20C6.7 16 6 3 12 3s5.3 13 11.2 17c.9.8.2 1.7-.9 1.5C15 20 15.5 10.2 12 10.2S9 20 1.7 21.5C.6 21.7-.1 20.8.8 20Z" />
      )}
    </svg>
  );
}

export const CATEGORY_ICON: Record<DiagCategory, LucideIcon> = {
  cache: Snowflake,
  friction: RotateCcw,
  schema: Plug,
  payloads: Package,
  wait: Hourglass,
};

/** Shades of one tone, strongest first, for the parts of a whole. */
export const FILLS = {
  accent: ["bg-accent", "bg-accent/72", "bg-accent/50", "bg-accent/34", "bg-accent/24", "bg-accent/18"],
  ink: ["bg-ink/90", "bg-ink/65", "bg-ink/46", "bg-ink/32", "bg-ink/22", "bg-ink/16"],
};

// ---- small multiples -----------------------------------------------------------------------------------------------

/** A row of tiny bars, one per slice of time. `marked` is the coral part of each, drawn on top. */
export function MicroBars({
  values,
  marked,
  alert = false,
  className,
}: {
  values: readonly number[];
  marked?: readonly number[];
  alert?: boolean;
  className?: string;
}) {
  const max = Math.max(1e-9, ...values);
  return (
    <span aria-hidden="true" className={cn("flex h-7 items-end gap-px", className)}>
      {values.map((v, i) => {
        const height = v > 0 ? Math.max(9, 100 * (v / max) ** 0.75) : 0;
        const part = marked && v > 0 ? Math.min(100, (100 * (marked[i] ?? 0)) / v) : 0;
        return (
          <span key={i} className={cn("flex min-w-0 flex-1 flex-col", v <= 0 && "bg-tick")} style={{ height: v > 0 ? `${height}%` : 1 }}>
            {part > 0 && <span className="w-full bg-accent" style={{ height: `${part}%` }} />}
            {v > 0 && <span className={cn("w-full flex-1", alert ? "bg-accent" : "bg-ink/55")} />}
          </span>
        );
      })}
    </span>
  );
}

/** A count as a block of dots, some filled. Each dot stands for more than one once there are too many to draw. */
export function DotCount({
  total,
  filled,
  cap = 48,
  dotClassName = "size-[5px]",
  className,
}: {
  total: number;
  filled: number;
  cap?: number;
  dotClassName?: string;
  className?: string;
}) {
  const shown = Math.min(cap, Math.max(1, Math.round(total)));
  const on = total > 0 ? Math.max(filled > 0 ? 1 : 0, Math.round((filled / total) * shown)) : 0;
  return (
    <span aria-hidden="true" className={cn("flex h-7 flex-wrap content-end gap-[3px]", className)}>
      {Array.from({ length: shown }, (_, i) => (
        <span key={i} className={cn("rounded-full", dotClassName, i < on ? "bg-ink/80" : "bg-tick")} />
      ))}
    </span>
  );
}

/** One bar cut into shares. */
export function MicroSplit({ parts, className }: { parts: readonly { value: number; tone: string }[]; className?: string }) {
  return (
    <span aria-hidden="true" className={cn("flex h-7 items-end gap-[2px]", className)}>
      {parts
        .filter((p) => p.value > 0)
        .map((p, i) => (
          <span key={i} className={cn("h-3 min-w-[3px] rounded-[2px]", p.tone)} style={{ flexGrow: p.value, flexBasis: 0 }} />
        ))}
    </span>
  );
}

// ---- panels --------------------------------------------------------------------------------------------------------

/** Follows the pointer with a soft light. The position goes through CSS variables, so nothing re-renders. */
export function trackLight(event: PointerEvent<HTMLElement>) {
  const el = event.currentTarget;
  const box = el.getBoundingClientRect();
  el.style.setProperty("--lx", `${(event.clientX - box.left).toFixed(0)}px`);
  el.style.setProperty("--ly", `${(event.clientY - box.top).toFixed(0)}px`);
}

/** A frame of cells divided by hairlines. */
export function Panel({ className, children, ...rest }: { className?: string; children: ReactNode; id?: string; "aria-label"?: string }) {
  return (
    <section className={cn("ic-frame grid grid-cols-1 gap-px", className)} {...rest}>
      {children}
    </section>
  );
}

export function Cell({
  title,
  note,
  right,
  className,
  children,
}: {
  title?: string;
  note?: ReactNode;
  right?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0 bg-card p-5 sm:p-7", className)}>
      {(title || right) && (
        <div className="mb-5 flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
          <div className="min-w-0">
            {title && <h2 className="text-[19px] font-semibold leading-snug tracking-[-0.03em]">{title}</h2>}
            {note && <p className="mt-0.5 text-[14px] text-pretty text-muted">{note}</p>}
          </div>
          {right}
        </div>
      )}
      {children}
    </div>
  );
}

// ---- states that keep their size -----------------------------------------------------------------------------------

/** One state of a cell that holds every state at once. Only the active one shows; the cell keeps the size of the largest. */
export function Layer({ active, as: Tag = "div", className, children }: { active: boolean; as?: "div" | "span"; className?: string; children: ReactNode }) {
  return (
    <Tag
      aria-hidden={!active}
      inert={!active}
      className={cn(
        "min-w-0 [grid-area:1/1] transition-[opacity,visibility] ease-out motion-reduce:transition-none",
        // The old state is gone before the new one comes in, so two never show through each other.
        active ? "visible opacity-100 delay-150 duration-300" : "invisible opacity-0 duration-150",
        className
      )}
    >
      {children}
    </Tag>
  );
}

/** Every state laid out in one place, so switching between them fades instead of resizing. */
export function Stack({
  active,
  as: Tag = "div",
  className,
  layerClassName,
  children,
}: {
  active: number;
  as?: "div" | "span";
  className?: string;
  layerClassName?: string;
  children: ReactNode[];
}) {
  return (
    <Tag className={cn("grid", className)}>
      {children.map((child, i) => (
        <Layer key={i} as={Tag} active={i === active} className={layerClassName}>
          {child}
        </Layer>
      ))}
    </Tag>
  );
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A figure whose digits roll into place like an odometer: up from zero when it first shows, then from one figure to the
 * next. Characters are matched from the right, so units and suffixes stay put while the digits turn. Set it with
 * `leading-none`; the wheels are one line tall.
 */
export function Odometer({ text, className }: { text: string; className?: string }) {
  const [live, setLive] = useState(reducedMotion);
  useEffect(() => {
    if (live) return;
    // Two frames, so the zeros are painted before the wheels start to turn.
    let id = requestAnimationFrame(() => (id = requestAnimationFrame(() => setLive(true))));
    return () => cancelAnimationFrame(id);
  }, [live]);

  // The width glides when the figure gains or loses a character, so the words after it slide rather than jump.
  const inner = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const measure = () => setWidth(el.offsetWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const chars = [...text];
  return (
    <span className={cn("relative inline-block whitespace-pre align-baseline", className)}>
      <span className="sr-only">{text}</span>
      <span
        aria-hidden="true"
        className="inline-block whitespace-pre transition-[width] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
        style={{ width }}
      >
        <span ref={inner} className="inline-block whitespace-pre">
          {chars.map((ch, i) => {
            const fromEnd = chars.length - i;
            return /\d/.test(ch) ? (
              <Wheel key={`d${fromEnd}`} digit={live ? Number(ch) : 0} delay={(fromEnd - 1) * 45} />
            ) : (
              <span
                key={`c${fromEnd}${ch}`}
                className="inline-block transition-[opacity,translate] duration-300 ease-out starting:translate-y-[0.35em] starting:opacity-0 motion-reduce:transition-none"
              >
                {ch}
              </span>
            );
          })}
        </span>
      </span>
    </span>
  );
}

/** One digit's wheel. The digit in the flow sets its width and baseline; the turning strip is drawn over it. */
function Wheel({ digit, delay }: { digit: number; delay: number }) {
  return (
    <span className="relative inline-block">
      <span className="invisible">0</span>
      <span className="absolute inset-x-0 -inset-y-[0.1em] overflow-hidden [mask-image:linear-gradient(transparent,#000_14%,#000_86%,transparent)]">
        <span
          className="absolute inset-x-0 top-0 flex flex-col transition-transform duration-[1100ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
          style={{ transform: `translateY(${-digit * 1.2}em)`, transitionDelay: `${delay}ms` }}
        >
          {"0123456789".split("").map((d) => (
            <span key={d} className="block h-[1.2em] text-center leading-[1.2em]">
              {d}
            </span>
          ))}
        </span>
      </span>
    </span>
  );
}

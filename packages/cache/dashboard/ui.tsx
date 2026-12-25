import { ArrowRight, Check, ChevronDown, Copy, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export { BrandGlyph, Logo } from "@/components/Logo";

// ---- page structure ------------------------------------------------------------------------------------------------

/** The one large statement each view opens with: a figure or a fact, then what it means. */
export function Hero({
  lead,
  leadTone = "ink",
  rest,
  body,
  aside,
}: {
  lead: string;
  leadTone?: "ink" | "accent";
  rest?: string;
  body: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div>
      <h1 className="text-[clamp(2.75rem,6.6vw,4.9rem)] font-semibold leading-[0.97] tracking-[-0.05em] text-balance">
        <span className={cn("block", leadTone === "accent" && "text-accent")}>{lead}</span>
        {/* The space keeps the two lines apart for a screen reader. */}
        {rest && <span className="block"> {rest}</span>}
      </h1>
      <div className="mt-6 flex flex-col justify-between gap-6 sm:mt-7 md:flex-row md:items-end">
        <p className="max-w-[54ch] text-[16.5px] leading-relaxed text-pretty text-muted">{body}</p>
        {aside && <div className="flex shrink-0 flex-wrap items-center gap-2.5">{aside}</div>}
      </div>
    </div>
  );
}

/** The title row of a page: what it found, and what you can do about all of it. */
export function PageHead({ title, body, aside }: { title: ReactNode; body: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-7 flex flex-col justify-between gap-x-10 gap-y-5 lg:flex-row lg:items-end">
      <div>
        <h1 className="text-[clamp(2rem,4vw,3rem)] font-semibold leading-[1.02] tracking-[-0.045em] text-balance">{title}</h1>
        <p className="mt-3 max-w-[68ch] text-pretty text-muted">{body}</p>
      </div>
      {aside && <div className="flex shrink-0 flex-wrap items-center gap-2.5">{aside}</div>}
    </div>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="border-t border-rule py-8 text-muted">{children}</p>;
}

/** Holds the page's shape while the first report is read, so nothing jumps when it lands. */
export function HeroSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label}>
      <div className="h-[clamp(2.6rem,6.4vw,4.7rem)] w-56 max-w-full rounded-xl bg-wash sm:w-80" />
      <div className="mt-2 h-[clamp(2.6rem,6.4vw,4.7rem)] w-72 max-w-full rounded-xl bg-wash sm:w-[30rem]" />
      <p className="mt-7 text-[16.5px] text-muted">{label}</p>
    </div>
  );
}

// ---- controls ------------------------------------------------------------------------------------------------------

export interface Option<T extends string> {
  id: T;
  label: string;
}

/** A quiet choice between a few views. The main tabs of a page use Kokonut's SmoothTab instead. */
export function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: readonly Option<T>[];
  value: T;
  onChange: (next: T) => void;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn("-mx-1 flex max-w-full items-center gap-0.5 overflow-x-auto px-1 py-1 [scrollbar-width:none]", className)}
    >
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={o.id === value}
          onClick={() => onChange(o.id)}
          className={cn(
            "h-8 shrink-0 cursor-pointer whitespace-nowrap rounded-full px-3 text-[14px] transition-colors duration-150",
            o.id === value ? "bg-wash font-medium text-ink" : "text-muted hover:text-ink"
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The same choice as a native select, where a row of buttons would not fit. */
export function Select<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: readonly Option<T>[];
  value: T;
  onChange: (next: T) => void;
  className?: string;
}) {
  return (
    <span className={cn("relative inline-flex items-center", className)}>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className="h-9 cursor-pointer appearance-none rounded-full bg-wash pr-8 pl-3.5 text-[14px] font-medium text-ink"
      >
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2.5 size-3.5 text-muted" />
    </span>
  );
}

/** Browsers allow a copy only just after a click, so the text is promised to the clipboard then and filled in later. */
function copyWhenReady(text: Promise<string>): Promise<void> {
  if (typeof ClipboardItem === "undefined") return text.then((t) => navigator.clipboard.writeText(t));
  return navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
}

export function CopyButton({
  text,
  label = "Copy",
  copiedLabel = "Copied",
  variant = "quiet",
  className,
}: {
  /** What to copy, or how to get it when it takes a moment. */
  text: string | (() => Promise<string>);
  label?: string;
  copiedLabel?: string;
  variant?: "primary" | "quiet" | "text";
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "loading" | "copied" | "failed" | "missing">("idle");

  useEffect(() => {
    if (state === "idle" || state === "loading") return;
    const t = window.setTimeout(() => setState("idle"), 1800);
    return () => window.clearTimeout(t);
  }, [state]);

  const Icon = state === "copied" ? Check : Copy;
  return (
    <button
      type="button"
      aria-busy={state === "loading"}
      onClick={() => {
        if (state === "loading") return;
        if (typeof text === "string") {
          navigator.clipboard.writeText(text).then(
            () => setState("copied"),
            () => setState("failed")
          );
          return;
        }
        setState("loading");
        let missing = false;
        const loaded = text().catch((e: unknown) => {
          missing = true;
          throw e;
        });
        copyWhenReady(loaded).then(
          () => setState("copied"),
          () => setState(missing ? "missing" : "failed")
        );
      }}
      className={cn(
        variant === "primary" && "btn-primary h-11 px-5 text-[15px]",
        variant === "quiet" && "btn-quiet h-9 px-3.5 text-[14px]",
        variant === "text" &&
          "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full text-[13.5px] font-medium text-muted transition-colors hover:text-ink",
        className
      )}
    >
      <Icon aria-hidden="true" className={variant === "primary" ? "size-4" : "size-3.5"} />
      <span aria-live="polite">
        {{ idle: label, loading: "Reading log", copied: copiedLabel, failed: "Copy blocked", missing: "Couldn’t read log" }[state]}
      </span>
    </button>
  );
}

export function Snippet({ title, text, copyLabel = "Copy" }: { title: string; text: string; copyLabel?: string }) {
  return (
    <div className="rounded-[16px] bg-code-bg ring-1 ring-rule">
      <div className="flex items-center justify-between gap-3 px-4 pt-3.5">
        <span className="text-[13.5px] text-muted">{title}</span>
        <CopyButton text={text} label={copyLabel} variant="text" />
      </div>
      <pre className="overflow-x-auto px-4 pt-3 pb-4 font-mono text-[12.5px] leading-[1.7] whitespace-pre-wrap [overflow-wrap:anywhere]">
        {text}
      </pre>
    </div>
  );
}

export function TextLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group inline-flex cursor-pointer items-center gap-1.5 text-[15px] font-medium text-ink"
    >
      <span className="underline decoration-rule decoration-1 underline-offset-[5px] transition-colors group-hover:decoration-ink">
        {children}
      </span>
      <ArrowRight
        aria-hidden="true"
        className="size-3.5 text-muted transition-transform duration-150 group-hover:translate-x-0.5"
      />
    </button>
  );
}

// ---- figures -------------------------------------------------------------------------------------------------------

/** Label and value pairs, one hairline each. */
export function Facts({ rows }: { rows: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className="border-b border-rule">
      {rows.map((r) => (
        <div key={r.label} className="flex items-baseline justify-between gap-6 border-t border-rule py-2.5 text-[14.5px]">
          <dt className="shrink-0 text-muted">{r.label}</dt>
          <dd className="min-w-0 text-right font-mono text-[13px] [overflow-wrap:anywhere]">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface BarRow {
  key: string;
  label: string;
  /** Set for paths, commands and other things read character by character. */
  mono?: boolean;
  sub?: string;
  value: string;
  valueNote?: string;
  /** 0 to 100. Drawn along the row's own hairline. */
  pct: number;
  alert?: boolean;
  pressed?: boolean;
  onClick?: () => void;
}

/** A ranked list whose dividing rules are its bars: the rule under each row is inked as far as its share. */
export function BarRows({ rows, initial = 8, label }: { rows: readonly BarRow[]; initial?: number; label?: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, initial);
  return (
    <div>
      <ul aria-label={label}>
        {shown.map((r) => {
          const inner = (
            <>
              <span className="min-w-0 flex-1">
                <span className={cn("block truncate", r.mono ? "font-mono text-[13.5px] leading-6" : "text-[15px]")}>
                  {r.label}
                </span>
                {r.sub && <span className="block truncate text-[13px] text-muted">{r.sub}</span>}
              </span>
              <span className="shrink-0 text-right">
                <span className={cn("block font-mono text-[13.5px] leading-6", r.alert && "text-accent-text")}>
                  {r.value}
                </span>
                {r.valueNote && <span className="block text-[13px] text-muted">{r.valueNote}</span>}
              </span>
              <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-px bg-rule" />
              <span
                aria-hidden="true"
                className={cn(
                  "absolute bottom-0 left-0 h-[2px] transition-[width] duration-300",
                  r.alert ? "bg-accent" : "bg-ink/55"
                )}
                style={{ width: `${Math.max(0, Math.min(100, r.pct))}%` }}
              />
            </>
          );
          const cls = "relative flex w-full items-start justify-between gap-6 py-3 text-left";
          return (
            <li key={r.key}>
              {r.onClick ? (
                <button
                  type="button"
                  aria-pressed={r.pressed}
                  onClick={r.onClick}
                  className={cn(cls, "cursor-pointer transition-colors hover:bg-wash", r.pressed && "bg-wash")}
                >
                  {inner}
                </button>
              ) : (
                <div className={cls}>{inner}</div>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > initial && (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          className="mt-4 cursor-pointer text-[14px] font-medium text-muted transition-colors hover:text-ink"
        >
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
    </div>
  );
}

// ---- slide-over ----------------------------------------------------------------------------------------------------

/**
 * The inspector every row opens. A native modal dialog, so focus, Escape and the inert page behind it come from the
 * browser. It keeps its last contents while it slides away.
 */
export function Drawer({
  open,
  onClose,
  label,
  step,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** What kind of thing is open, such as "Finding". */
  label: string;
  /** Moves to the neighbouring row without closing. */
  step?: { index: number; count: number; onStep: (next: number) => void };
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const last = useRef<{ children: ReactNode; step: typeof step }>({ children, step });
  if (open) last.current = { children, step };
  const shown = last.current;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [step?.index, open]);

  const s = shown.step;
  return (
    <dialog
      ref={ref}
      aria-label={label}
      className="ic-drawer"
      onClose={onClose}
      onClick={(e) => {
        // The backdrop belongs to the dialog element itself; everything inside is a child.
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full flex-col">
        <div className="flex h-16 shrink-0 items-center justify-between gap-3 border-b border-rule pr-3 pl-6 sm:pr-5 sm:pl-9">
          <span className="text-[14px] text-muted">
            {label}
            {s && s.count > 1 && (
              <span className="tabular-nums">
                {" "}
                {s.index + 1} of {s.count}
              </span>
            )}
          </span>
          <div className="flex items-center gap-1">
            {s && s.count > 1 && (
              <>
                <button
                  type="button"
                  disabled={s.index === 0}
                  onClick={() => s.onStep(s.index - 1)}
                  className="h-9 cursor-pointer rounded-full px-3 text-[14px] text-muted transition-colors hover:bg-wash hover:text-ink disabled:pointer-events-none disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={s.index === s.count - 1}
                  onClick={() => s.onStep(s.index + 1)}
                  className="h-9 cursor-pointer rounded-full px-3 text-[14px] text-muted transition-colors hover:bg-wash hover:text-ink disabled:pointer-events-none disabled:opacity-40"
                >
                  Next
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="inline-flex size-9 cursor-pointer items-center justify-center rounded-full text-muted transition-colors hover:bg-wash hover:text-ink"
            >
              <X aria-hidden="true" className="size-4.5" />
            </button>
          </div>
        </div>
        <div ref={bodyRef} className="flex-1 overflow-y-auto overscroll-contain px-6 pt-8 pb-14 sm:px-9">
          {shown.children}
        </div>
      </div>
    </dialog>
  );
}

export function DrawerTitle({
  eyebrow,
  title,
  figure,
  figureNote,
  alert,
}: {
  eyebrow?: string;
  title: string;
  figure?: string;
  figureNote?: string;
  alert?: boolean;
}) {
  return (
    <header>
      {eyebrow && <p className="text-[14px] text-muted">{eyebrow}</p>}
      <h2 className="mt-1.5 text-[25px] font-semibold leading-[1.15] tracking-[-0.035em] text-balance [overflow-wrap:anywhere]">
        {title}
      </h2>
      {figure && (
        <p className="mt-6 flex flex-wrap items-baseline gap-x-3">
          <span
            className={cn(
              "text-[46px] font-semibold leading-none tracking-[-0.045em]",
              alert && "text-accent"
            )}
          >
            {figure}
          </span>
          {figureNote && <span className="text-muted">{figureNote}</span>}
        </p>
      )}
    </header>
  );
}

export function DrawerPart({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-9">
      <h3 className="mb-3 text-[16px] font-semibold tracking-[-0.02em]">{title}</h3>
      {children}
    </section>
  );
}

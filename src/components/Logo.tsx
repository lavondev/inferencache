import { cn } from "@/lib/utils";

/**
 * Classic Circle iC mark: a 232-degree bone C arc completed into one unbroken
 * TTL circle by a coral-red curved i (dot + stem).
 */
export function BrandGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={cn("size-7 shrink-0", className)}
    >
      <rect
        x="0.75"
        y="0.75"
        width="30.5"
        height="30.5"
        rx="8"
        className="fill-[#141413] stroke-[#141413]/20 dark:fill-[#181817] dark:stroke-[#efefea]/16"
        strokeWidth="1.25"
      />
      <path
        d="M 19.95 24.09 A 9 9 0 1 1 19.95 7.91"
        stroke="#efefea"
        strokeWidth="3.6"
        strokeLinecap="round"
      />
      <circle cx="23.79" cy="11.5" r="1.95" fill="#eb6a63" />
      <path
        d="M 24.99 16.31 A 9 9 0 0 1 23.79 20.5"
        stroke="#eb6a63"
        strokeWidth="3.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-2.5 text-ink", className)}>
      <BrandGlyph />
      <span className="text-[15.5px] font-semibold tracking-[-0.025em]">Inferencache</span>
    </span>
  );
}

"use client";

import { Check, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { CopyNpxButton } from "./CopyNpxButton";

const TOTAL_TICKS = 40; // 4.0s at 100ms per tick

const SEGMENTS = [
  { text: "Scanning local transcripts for ", color: null, at: 0 },
  { text: "5m cache cliffs", color: "var(--lane-ttl)", at: 4 },
  { text: ", ", color: null, at: 10 },
  { text: "idle MCP schemas", color: "var(--lane-mcp)", at: 11 },
  { text: ", ", color: null, at: 17 },
  { text: "jumbo payloads", color: "var(--lane-bloat)", at: 18 },
  { text: ", and ", color: null, at: 24 },
  { text: "retry spirals.", color: "var(--lane-route)", at: 25 },
] as const;

function StatusRing({ done, active, color }: { done: boolean; active: boolean; color: string }) {
  if (done) {
    return (
      <span
        className="ic-chip-in inline-flex size-[18px] items-center justify-center rounded-full text-white"
        style={{ backgroundColor: color }}
        aria-hidden="true"
      >
        <Check className="size-2.5" strokeWidth={3} />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-[18px] rounded-full border-[1.5px] border-rule",
        active && "animate-spin border-t-ink motion-reduce:animate-none"
      )}
      style={active ? { borderTopColor: color } : undefined}
    />
  );
}

export function HeroForensicsDeck() {
  const [tick, setTick] = useState(0);
  const [runId, setRunId] = useState(0);

  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const id = window.setInterval(() => {
      setTick((prev) => {
        if (reduced) {
          window.clearInterval(id);
          return TOTAL_TICKS;
        }
        if (prev >= TOTAL_TICKS) {
          window.clearInterval(id);
          return TOTAL_TICKS;
        }
        return prev + 1;
      });
    }, reduced ? 16 : 100);

    return () => window.clearInterval(id);
  }, [runId]);

  const elapsed = (tick / 10).toFixed(1);
  const formattedClock = `0:0${Math.min(4, Math.floor(tick / 10))}`;
  const progress = tick / TOTAL_TICKS;

  const ttlActive = tick >= 4;
  const ttlDone = tick >= 22;
  const mcpActive = tick >= 11;
  const mcpDone = tick >= 28;
  const bloatActive = tick >= 18;
  const bloatDone = tick >= 34;
  const routeActive = tick >= 25;
  const routeDone = tick >= 39;

  const wasteFound =
    (ttlDone ? 97.48 : ttlActive ? 97.48 * Math.min(1, (tick - 4) / 18) : 0) +
    (routeDone ? 25.65 : routeActive ? 25.65 * Math.min(1, (tick - 25) / 14) : 0);

  return (
    <div>
      <div className="ic-bento-frame">
        {/* Top live scan prompt bar */}
        <div className="flex items-start justify-between gap-4 bg-paper px-5 py-5 sm:px-8 sm:py-6">
          <p className="text-[18px] font-medium leading-[1.45] tracking-[-0.02em] text-ink sm:text-[22px]">
            {SEGMENTS.map((seg) => {
              const revealed = tick >= seg.at;
              return (
                <span
                  key={seg.text}
                  className={cn(
                    "transition-opacity duration-300",
                    revealed ? "opacity-100" : "opacity-25"
                  )}
                  style={
                    seg.color && revealed
                      ? {
                          textDecorationLine: "underline",
                          textDecorationColor: seg.color,
                          textDecorationThickness: "2px",
                          textUnderlineOffset: "5px",
                        }
                      : undefined
                  }
                >
                  {seg.text}
                </span>
              );
            })}
            {tick < TOTAL_TICKS && (
              <span
                aria-hidden="true"
                className="ml-1 inline-block h-[19px] w-[2px] translate-y-[3px] animate-pulse bg-ink motion-reduce:hidden"
              />
            )}
          </p>
          <span
            className="shrink-0 pt-1 font-mono text-[13px] text-faint tabular-nums"
            aria-label={`Elapsed ${elapsed} seconds`}
          >
            {formattedClock}
          </span>
        </div>

        {/* 4 parallel forensic detector lanes separated by 1px --rule seams */}
        <div className="mt-px grid grid-cols-1 gap-px bg-rule sm:grid-cols-2 lg:grid-cols-4">
          {/* Lane 1: TTL Cache Breaks */}
          <div className="flex min-h-[264px] flex-col justify-between bg-paper p-5 sm:p-6">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: "var(--lane-ttl)" }}
                    aria-hidden="true"
                  />
                  <span className="text-[14px] font-semibold tracking-[-0.015em] text-ink">
                    TTL Cache Breaks
                  </span>
                </div>
                <StatusRing done={ttlDone} active={ttlActive} color="var(--lane-ttl)" />
              </div>
              <p className="mt-1 text-[13px] text-faint">5m &amp; 1h idle expirations</p>
            </div>

            {/* Minimal vector cliff trace */}
            <div className="my-5">
              <svg viewBox="0 0 220 84" className="h-[84px] w-full overflow-visible" fill="none">
                <line x1="0" y1="70" x2="220" y2="70" stroke="var(--rule)" strokeWidth="1" />
                <line
                  x1="126"
                  y1="8"
                  x2="126"
                  y2="70"
                  stroke="var(--lane-ttl)"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  opacity={ttlActive ? 0.55 : 0.15}
                />
                <path
                  d="M 8 22 L 122 22 L 130 62 L 212 62"
                  stroke="var(--lane-ttl)"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={ttlActive ? 1 : 0.2}
                />
                <circle cx="8" cy="22" r="3" fill="var(--paper)" stroke="var(--ink)" strokeWidth="1.5" />
                <circle
                  cx="126"
                  cy="62"
                  r="3.5"
                  fill="var(--lane-ttl)"
                  opacity={ttlDone ? 1 : 0.3}
                />
                <text x="8" y="12" fill="var(--faint)" fontSize="9.5" fontFamily="var(--font-mono)">
                  97% warm
                </text>
                <text x="133" y="20" fill="var(--lane-ttl)" fontSize="9.5" fontFamily="var(--font-mono)">
                  5m cliff
                </text>
                <text x="133" y="54" fill="var(--faint)" fontSize="9.5" fontFamily="var(--font-mono)">
                  cold rewrite
                </text>
              </svg>
            </div>

            <div className="flex items-baseline justify-between gap-2 text-[13px]">
              <span className={ttlDone ? "text-ink" : "text-faint"}>
                {ttlDone ? "64 cold restarts" : ttlActive ? "Checking turn gaps..." : "Waiting"}
              </span>
              <span className="font-mono text-[13px] font-medium text-ink tabular-nums">
                {ttlDone ? "$97.48" : "—"}
              </span>
            </div>
          </div>

          {/* Lane 2: Idle MCP Schema Tax */}
          <div className="flex min-h-[264px] flex-col justify-between bg-paper p-5 sm:p-6">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: "var(--lane-mcp)" }}
                    aria-hidden="true"
                  />
                  <span className="text-[14px] font-semibold tracking-[-0.015em] text-ink">
                    Idle MCP Tax
                  </span>
                </div>
                <StatusRing done={mcpDone} active={mcpActive} color="var(--lane-mcp)" />
              </div>
              <p className="mt-1 text-[13px] text-faint">Turn-1 declared tool overhead</p>
            </div>

            <div className="my-5 space-y-2">
              {[
                { name: "postgres-mcp", tok: "4.1k", used: true },
                { name: "linear-mcp", tok: "6.4k", used: false },
                { name: "figma-mcp", tok: "5.2k", used: false },
                { name: "slack-mcp", tok: "2.6k", used: false },
              ].map((srv) => (
                <div
                  key={srv.name}
                  className={cn(
                    "flex items-center justify-between rounded-lg border px-2.5 py-1.5 font-mono text-[11.5px] transition-opacity duration-300",
                    !mcpActive
                      ? "border-rule opacity-35"
                      : srv.used
                        ? "border-rule bg-wash text-ink"
                        : "border-rule/70 bg-transparent text-faint"
                  )}
                >
                  <span className="flex items-center gap-1.5">
                    <span
                      className="size-1.5 rounded-full"
                      style={{
                        backgroundColor: srv.used ? "var(--lane-route)" : "var(--lane-mcp)",
                        opacity: srv.used ? 1 : 0.75,
                      }}
                    />
                    <span className={!srv.used && mcpDone ? "line-through decoration-faint/60" : ""}>
                      {srv.name}
                    </span>
                  </span>
                  <span className="tabular-nums">
                    {srv.used ? "used" : mcpDone ? `0 calls · ${srv.tok}` : srv.tok}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex items-baseline justify-between gap-2 text-[13px]">
              <span className={mcpDone ? "text-ink" : "text-faint"}>
                {mcpDone ? "4 of 6 servers idle" : mcpActive ? "Measuring Turn 1..." : "Waiting"}
              </span>
              <span className="font-mono text-[13px] font-medium text-ink tabular-nums">
                {mcpDone ? "67% idle" : "—"}
              </span>
            </div>
          </div>

          {/* Lane 3: Payload Bloat */}
          <div className="flex min-h-[264px] flex-col justify-between bg-paper p-5 sm:p-6">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: "var(--lane-bloat)" }}
                    aria-hidden="true"
                  />
                  <span className="text-[14px] font-semibold tracking-[-0.015em] text-ink">
                    Payload Bloat
                  </span>
                </div>
                <StatusRing done={bloatDone} active={bloatActive} color="var(--lane-bloat)" />
              </div>
              <p className="mt-1 text-[13px] text-faint">&gt;=16 KB tool outputs &amp; files</p>
            </div>

            <div className="my-5 space-y-2.5">
              {[
                { label: "Whole-file reads", pct: 84, size: "48 KB" },
                { label: "DOM screenshots", pct: 62, size: "34 KB" },
                { label: "Unpaged logs", pct: 46, size: "22 KB" },
              ].map((bar) => (
                <div key={bar.label}>
                  <div className="mb-1 flex justify-between font-mono text-[11px] text-faint">
                    <span>{bar.label}</span>
                    <span className="tabular-nums">{bar.size}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-wash">
                    <div
                      className="h-full rounded-full transition-[width] duration-700 ease-[cubic-bezier(0.23,1,0.32,1)]"
                      style={{
                        width: bloatActive ? `${bar.pct}%` : "12%",
                        backgroundColor: "var(--lane-bloat)",
                        opacity: bloatDone ? 0.92 : 0.45,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-baseline justify-between gap-2 text-[13px]">
              <span className={bloatDone ? "text-ink" : "text-faint"}>
                {bloatDone ? "962 jumbo results" : bloatActive ? "Scanning tool bytes..." : "Waiting"}
              </span>
              <span className="font-mono text-[13px] font-medium text-ink tabular-nums">
                {bloatDone ? "79% share" : "—"}
              </span>
            </div>
          </div>

          {/* Lane 4: Retry & Routing */}
          <div className="flex min-h-[264px] flex-col justify-between bg-paper p-5 sm:p-6">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: "var(--lane-route)" }}
                    aria-hidden="true"
                  />
                  <span className="text-[14px] font-semibold tracking-[-0.015em] text-ink">
                    Retry &amp; Routing
                  </span>
                </div>
                <StatusRing done={routeDone} active={routeActive} color="var(--lane-route)" />
              </div>
              <p className="mt-1 text-[13px] text-faint">Error streaks &amp; flagship subagents</p>
            </div>

            <div className="my-5 rounded-xl border border-rule bg-card/60 p-3 font-mono text-[11.5px]">
              <div className="flex items-center justify-between text-muted">
                <span>bash retry ×4</span>
                <span className="text-lane-ttl">$14.20</span>
              </div>
              <div className="my-2 h-px bg-rule" />
              <div className="flex items-center justify-between text-muted">
                <span>explore → opus</span>
                <span className="text-lane-route">use flash</span>
              </div>
              <div className="my-2 h-px bg-rule" />
              <div className="flex items-center justify-between text-faint">
                <span>parse health</span>
                <span className={routeDone ? "text-lane-route" : ""}>
                  {routeDone ? "100% ok" : "..."}
                </span>
              </div>
            </div>

            <div className="flex items-baseline justify-between gap-2 text-[13px]">
              <span className={routeDone ? "text-ink" : "text-faint"}>
                {routeDone ? "3 streaks · 2 fixes" : routeActive ? "Checking routing..." : "Waiting"}
              </span>
              <span className="font-mono text-[13px] font-medium text-ink tabular-nums">
                {routeDone ? "$25.65" : "—"}
              </span>
            </div>
          </div>
        </div>

        {/* Bottom budget & action footer bar */}
        <div className="mt-px flex flex-col justify-between gap-5 bg-paper px-5 py-5 sm:flex-row sm:items-center sm:px-8 sm:py-6">
          <div className="min-w-0 flex-1 max-w-md">
            <p className="text-[12.5px] text-faint">
              30-day sample · Claude Code · Codex · Antigravity
            </p>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-[28px] font-semibold tracking-[-0.03em] text-ink tabular-nums">
                ${wasteFound.toFixed(2)}
              </span>
              <span className="text-[13.5px] text-muted">
                recoverable API-equivalent waste
              </span>
            </div>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-wash">
              <div
                className="h-full rounded-full bg-ink transition-[width] duration-150 ease-out"
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <CopyNpxButton
              placement="hero-deck"
              label="Run on your logs"
              copiedLabel="Copied npx command"
              className="h-11 px-5"
            />
          </div>
        </div>
      </div>

      {/* Subtle caption + Replay action below frame, matching Fleet */}
      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 px-1 text-[13px] text-faint">
        <p>
          Sample 30-day scan across three coding agents. Your local logs never leave your machine.
        </p>
        <button
          type="button"
          onClick={() => {
            setTick(0);
            setRunId((r) => r + 1);
          }}
          className="inline-flex cursor-pointer items-center gap-1.5 text-muted transition-colors hover:text-ink"
        >
          <RotateCcw className="size-3.5" aria-hidden="true" />
          <span>Replay</span>
        </button>
      </div>
    </div>
  );
}

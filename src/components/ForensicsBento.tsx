"use client";

import { useMemo, useState } from "react";
import AIContextMeter, { type ContextSegment } from "@/components/kokonutui/ai-context-meter";
import AppleActivityCard, { type ActivityData } from "@/components/kokonutui/apple-activity-card";
import MetricCard, { type MetricEvent, type MetricPoint } from "@/components/kokonutui/metric-card";
import { cn } from "@/lib/utils";

interface McpToggle {
  id: string;
  label: string;
  tokens: number;
  idle: boolean;
}

const MCP_SERVERS: readonly McpToggle[] = [
  { id: "linear", label: "linear-mcp", tokens: 6400, idle: true },
  { id: "figma", label: "figma-mcp", tokens: 5200, idle: true },
  { id: "slack", label: "slack-mcp", tokens: 2600, idle: true },
];

const AGENT_RINGS: ActivityData[] = [
  {
    label: "Claude Code",
    color: "#2f80ed",
    colorEnd: "#5cb6ff",
    size: 156,
    current: 94,
    target: 100,
    unit: "%",
  },
  {
    label: "Codex",
    color: "#5cb6ff",
    colorEnd: "#a9d6ff",
    size: 120,
    current: 88,
    target: 100,
    unit: "%",
  },
  {
    label: "Antigravity",
    color: "#8ea3b8",
    colorEnd: "#cdd9e5",
    size: 84,
    current: 91,
    target: 100,
    unit: "%",
  },
];

function buildSpendHistory(): { data: MetricPoint[]; events: MetricEvent[] } {
  const days = 180;
  const end = Date.parse("2026-12-15T00:00:00Z");
  const DAY = 86_400_000;
  let seed = 109;
  const rand = () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
  const data: MetricPoint[] = [];
  for (let i = 0; i < days; i++) {
    const t = end - (days - 1 - i) * DAY;
    const afterMcpTrim = i >= days - 21;
    const afterPaging = i >= days - 10;
    const freshBase = afterPaging ? 7.2 : afterMcpTrim ? 10.4 : 16.5;
    const writeBase = afterMcpTrim ? 5.0 : 9.4;
    const readBase = 4.2;
    data.push({
      date: new Date(t).toISOString().slice(0, 10),
      parts: [
        Math.round((freshBase + rand() * 4.5) * 10) / 10,
        Math.round((writeBase + rand() * 3.1) * 10) / 10,
        Math.round((readBase + rand() * 1.8) * 10) / 10,
      ],
    });
  }
  const events: MetricEvent[] = [
    { date: data[days - 21].date, label: "Trimmed 4 idle MCPs" },
    { date: data[days - 10].date, label: "Paged large reads" },
  ];
  return { data, events };
}

export function ForensicsBento() {
  // Card 1: interactive idle MCP toggle wired into Kokonut UI AIContextMeter
  const [enabledMcps, setEnabledMcps] = useState<Record<string, boolean>>({
    linear: true,
    figma: true,
    slack: true,
  });

  const activeMcpTokens = MCP_SERVERS.reduce(
    (sum, s) => sum + (enabledMcps[s.id] ? s.tokens : 0),
    4100 // active postgres-mcp
  );

  const contextSegments: ContextSegment[] = useMemo(
    () => [
      { id: "system", label: "System & repo rules", tokens: 6200, color: "bg-ink/30" },
      { id: "mcp", label: "MCP tool schemas", tokens: activeMcpTokens, color: "bg-signal" },
      { id: "files", label: "Jumbo files & diffs", tokens: 44800, color: "bg-signal/45" },
      { id: "turns", label: "Conversation turns", tokens: 68400, color: "bg-ink/70" },
    ],
    [activeMcpTokens]
  );

  // Card 2: interactive TTL pause-cliff simulator (120k context on Sonnet 4.x list rates: $0.30/M read, $3.75/M 5m write, $6.00/M 1h write)
  const [pauseMins, setPauseMins] = useState(7);
  const expired5m = pauseMins > 5;
  const expired1h = pauseMins > 60;
  const turnCost = expired1h ? 0.72 : expired5m ? 0.45 : 0.036;

  // Card 3: seeded spend history for Kokonut UI MetricCard
  const { data: spendData, events: spendEvents } = useMemo(() => buildSpendHistory(), []);

  return (
    <section aria-labelledby="forensics-bento-heading" className="py-16 sm:py-24 lg:py-0">
      <div className="ic-screen lg:flex lg:flex-col lg:justify-center">
        <div className="mb-10 max-w-2xl sm:mb-12">
          <h2
            id="forensics-bento-heading"
            className="text-[clamp(1.95rem,4.2vw,3.25rem)] font-semibold leading-[1.02] tracking-[-0.04em] text-balance text-ink"
          >
            Pinpoint the cause
          </h2>
          <p className="mt-3.5 text-[16.5px] leading-relaxed text-muted sm:text-[17.5px]">
            Inferencache isolates every cache cliff, idle tool schema,
            and oversized file draining your 5-hour and weekly quota.
          </p>
        </div>

        {/* Fleet-style 1px-seamed bento frames. Row 1: 4+2 cols, with the heading; row 2: 3+3 cols, a screen of its own. */}
        <div className="ic-bento-frame grid grid-cols-1 gap-px lg:grid-cols-6">
          {/* Card 1 (wide): Kokonut UI AIContextMeter + live MCP toggle */}
          <div className="flex flex-col justify-between gap-7 bg-paper p-6 sm:p-8 lg:col-span-4">
            <div className="max-w-lg">
              <h3 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
                Measure unused MCP &amp; Turn-1 schema tax
              </h3>
              <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted">
                Every connected MCP server sits in Turn 1 at ~4 chars/token even when untouched. Toggle idle
                servers below to see how much room comes back before compaction.
              </p>
            </div>

            <div className="grid gap-5 md:grid-cols-[1.15fr_0.85fr] md:items-center">
              <AIContextMeter
                inline
                model="Claude Code · 200k window"
                limit={200_000}
                compactAt={0.8}
                segments={contextSegments}
              />

              <div className="space-y-2.5">
                <p className="font-mono text-[11.5px] text-faint">Toggle idle MCP servers</p>
                {MCP_SERVERS.map((srv) => {
                  const on = enabledMcps[srv.id];
                  return (
                    <button
                      key={srv.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() =>
                        setEnabledMcps((prev) => ({ ...prev, [srv.id]: !prev[srv.id] }))
                      }
                      className={cn(
                        "flex w-full cursor-pointer items-center justify-between rounded-xl border px-3.5 py-2.5 text-left text-[13px] transition-colors duration-150",
                        on
                          ? "border-rule bg-card text-ink"
                          : "border-rule/60 bg-transparent text-faint hover:bg-wash"
                      )}
                    >
                      <span className="flex items-center gap-2 font-mono text-[12px]">
                        <span
                          className="size-2 rounded-full transition-opacity"
                          style={{
                            backgroundColor: on ? "var(--lane-mcp)" : "var(--faint)",
                            opacity: on ? 1 : 0.4,
                          }}
                        />
                        <span className={cn(!on && "line-through")}>{srv.label}</span>
                      </span>
                      <span className="font-mono text-[11.5px] tabular-nums">
                        {on ? `+${(srv.tokens / 1000).toFixed(1)}k` : "disabled"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Card 2 (narrow): Fleet-style interactive pause-cost slider */}
          <div className="flex flex-col justify-between gap-7 bg-paper p-6 sm:p-8 lg:col-span-2">
            <div>
              <h3 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
                Catch 5-minute cache cliffs
              </h3>
              <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted">
                Step away past the cache TTL and the next prompt rewrites your entire warm context at full cold
                input cost.
              </p>
            </div>

            <div className="space-y-4">
              <div>
                <p className="text-[12.5px] text-faint">Idle gap before next prompt</p>
                <div className="mt-1 flex items-baseline justify-between">
                  <span className="text-[38px] font-semibold leading-none tracking-[-0.04em] text-ink tabular-nums">
                    {pauseMins}m
                  </span>
                  <span
                    className={cn(
                      "font-mono text-[12px] font-medium",
                      expired5m ? "text-lane-ttl" : "text-lane-route"
                    )}
                  >
                    {expired1h ? "1h TTL expired" : expired5m ? "5m TTL expired" : "Cache warm"}
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={65}
                  value={pauseMins}
                  aria-label="Idle pause duration in minutes"
                  onChange={(e) => setPauseMins(Number(e.target.value))}
                  className="ic-slider mt-4"
                />
                <div className="mt-1.5 flex justify-between font-mono text-[11px] text-faint">
                  <span>1m</span>
                  <span>5m cliff</span>
                  <span>60m</span>
                </div>
              </div>

              <div className="rounded-[16px] border border-rule bg-card p-3.5">
                <div className="flex items-center justify-between text-[13px]">
                  <span className="text-muted">120k context turn</span>
                  <span className="font-mono font-semibold text-ink tabular-nums">
                    ${turnCost < 0.1 ? turnCost.toFixed(3) : turnCost.toFixed(2)}
                  </span>
                </div>
                <p
                  className={cn(
                    "mt-1 text-[12px]",
                    expired5m ? "text-lane-ttl" : "text-lane-route"
                  )}
                >
                  {expired1h
                    ? "20× more expensive on 1h cold cache rewrite"
                    : expired5m
                      ? "12.5× more expensive than warm cache replay"
                      : "Served from warm prompt cache (90% off)"}
                </p>
              </div>
            </div>
          </div>

        </div>
      </div>

      <div className="ic-screen lg:flex lg:flex-col lg:justify-center mt-4 lg:mt-0">
        <div className="mb-10 max-w-2xl sm:mb-12 lg:mb-8">
          <h2
            id="forensics-trace-heading"
            className="text-[clamp(1.95rem,4.2vw,3.25rem)] font-semibold leading-[1.02] tracking-[-0.04em] text-balance text-ink"
          >
            Follow every token
          </h2>
          <p className="mt-3.5 text-[16.5px] leading-relaxed text-muted sm:text-[17.5px]">
            Split spend into fresh work and cache reads, and compare your agents
            side by side.
          </p>
        </div>

        <div className="ic-bento-frame grid grid-cols-1 gap-px lg:grid-cols-6">
          {/* Card 3: Kokonut UI MetricCard — 30d spend trajectory */}
          <div className="flex flex-col justify-between gap-6 bg-paper p-6 sm:p-8 lg:col-span-3">
            <div>
              <h3 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
                Fresh work vs. cache read
              </h3>
              <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted">
                See why a 97% hit rate still drains weekly limits, and watch fixes bend daily spend.
              </p>
            </div>

            <MetricCard
              label="API-equiv work"
              segments={["Fresh work", "Cache write", "Cache read"]}
              data={spendData}
              events={spendEvents}
              periods={[7, 30, 90]}
              defaultPeriod={30}
              format="currency"
            />
          </div>

          {/* Card 4: Kokonut UI AppleActivityCard — 3 agents concentric rings */}
          <div className="flex flex-col justify-between gap-6 bg-paper p-6 sm:p-8 lg:col-span-3">
            <div>
              <h3 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
                Three agents, one lens
              </h3>
              <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted">
                Inspect Claude Code, Codex, and Antigravity cache health side by side from disk logs.
              </p>
            </div>

            <div className="flex flex-1 items-center justify-center rounded-[18px] border border-rule bg-card px-4 py-5">
              <AppleActivityCard
                compact
                hideTitle
                activities={AGENT_RINGS}
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

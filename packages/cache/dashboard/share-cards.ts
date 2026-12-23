import type { Tool, UsageData } from "../src/usage";
import {
  type AgentFilter,
  breakCauses,
  type CauseRow,
  compact,
  fmtSharePct,
  matchesAgent,
  plural,
  price,
  RANGE_META,
  TOOL_META,
  tokens,
  wasteFor,
} from "./model";

/**
 * The figures behind the share images. A card holds counts only: never a project, path, branch, session or prompt, so
 * an image made from someone's logs is safe to post.
 */

export type Tone = "signal" | "accent" | "ink" | "mid" | "dim";

export interface LegendItem {
  /** The color it explains. A note about the whole picture has none. */
  tone?: Tone;
  text: string;
}

export type ShareVisual =
  /** Equal dots, `lit` of them bright. */
  | { kind: "dots"; total: number; lit: number }
  /** One block per unit, in runs of a tone. A run may end in part of a block. */
  | { kind: "blocks"; runs: { tone: Tone; count: number }[] }
  | { kind: "bars"; rows: { label: string; amount: number; text: string; tone: Tone }[] }
  /** What was in context, how long the pause was, and what was sent again after it. */
  | { kind: "gap"; before: number; after: number; beforeText: string; gapText: string; afterText: string };

export interface ShareCard {
  id: "reread" | "plan" | "pause" | "waste";
  /** Its name in the picker. */
  name: string;
  figure: string;
  figureTone: Tone;
  claim: string;
  /** Which agents and which days. */
  scope: string;
  visual: ShareVisual;
  legend: LegendItem[];
  /** Text to post beside the image. */
  caption: string;
  /** The logs were written by scripts/demo-logs.mjs, so the image has to say so. */
  sample: boolean;
}

export const SHARE_COMMAND = "npx @inferencache/cache dashboard --open";
export const DOTS = 500;
/** More blocks than this are too small to count, so the card is left out. */
const MAX_BLOCKS = 400;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The dashboard's names for the causes assume its method page; these have to make sense to someone scrolling past. */
const CAUSE_LABEL: Record<CauseRow["key"], string> = {
  "5m": "Paused 5+ minutes",
  "1h": "Paused 1+ hour",
  active: "Cache missed mid-work",
  shape: "Prompt or tools changed",
};

/** A pause in words, to the nearest minute, hour or day: "37 minutes". */
function pauseWords(ms: number): { count: number; unit: string } {
  if (ms < 90 * MINUTE) return { count: Math.max(1, Math.round(ms / MINUTE)), unit: "minute" };
  if (ms < 48 * HOUR) return { count: Math.round(ms / HOUR), unit: "hour" };
  return { count: Math.round(ms / (24 * HOUR)), unit: "day" };
}

const listNames = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** Every session comes from the demo script, which starts each id with "demo-". */
export const isSampleData = (data: UsageData): boolean =>
  data.insights.sessions.length > 0 && data.insights.sessions.every((s) => s.session.startsWith("demo-"));

export function shareCards(data: UsageData, agent: AgentFilter): ShareCard[] {
  const tools = data.tools.filter((t) => t.found && t.totals.events > 0 && matchesAgent(t.tool, agent));
  if (tools.length === 0) return [];
  const { within } = RANGE_META[data.range.key];
  const sample = isSampleData(data);
  const scopeOf = (list: readonly Tool[], days: string) => `${listNames(list.map((t) => TOOL_META[t].name))}, ${days}`;
  const scope = scopeOf(
    tools.map((t) => t.tool),
    within
  );
  const cards: ShareCard[] = [];
  const add = (card: Omit<ShareCard, "caption" | "sample">, says: string) =>
    cards.push({
      ...card,
      sample,
      caption: `${sample ? "Sample data, not real usage.\n\n" : ""}${says}\n\nCounted from the logs already on my machine:\n${SHARE_COMMAND}`,
    });

  // 1. How much of the work was the same context read back.
  const sum = (pick: (t: (typeof tools)[number]["totals"]) => number) => tools.reduce((a, t) => a + pick(t.totals), 0);
  const cached = sum((t) => t.cacheRead);
  const fresh = sum((t) => t.input + t.output + t.cacheWrite);
  const all = cached + fresh;
  if (cached > 0 && fresh > 0 && cached > fresh) {
    const share = fmtSharePct(cached, all);
    add(
      {
        id: "reread",
        name: "Re-reads",
        figure: share,
        figureTone: "ink",
        claim: `of my agents' ${tokens(all)} were re-reads of context they already had`,
        scope,
        visual: { kind: "dots", total: DOTS, lit: Math.max(1, Math.round((DOTS * fresh) / all)) },
        legend: [
          { tone: "signal", text: `${compact(fresh)} fresh` },
          { tone: "dim", text: `${compact(cached)} read back from cache` },
        ],
      },
      `${share} of the ${tokens(all)} my coding agents used in ${within} were re-reads of context they already had.\n\nOnly ${compact(fresh)} were fresh.`
    );
  }

  // 2. What a flat plan did, at API prices. The figure always covers 30 days, whatever the range.
  const best = tools
    .flatMap((t) => (t.plan?.monthlyUsd && t.multiple && t.multiple >= 2 ? [{ tool: t.tool, last30Usd: t.last30Usd, paidUsd: t.plan.monthlyUsd, multiple: t.multiple }] : []))
    .sort((a, b) => b.multiple - a.multiple)[0];
  if (best && best.multiple <= MAX_BLOCKS) {
    const value = price(Math.round(best.last30Usd));
    const paid = price(best.paidUsd);
    const { name } = TOOL_META[best.tool];
    add(
      {
        id: "plan",
        name: "Plan value",
        figure: value,
        figureTone: "signal",
        claim: `of ${name} work at API prices, on a ${paid} plan`,
        scope: scopeOf([best.tool], RANGE_META["30d"].within),
        visual: {
          kind: "blocks",
          runs: [
            { tone: "ink", count: 1 },
            { tone: "signal", count: best.multiple - 1 },
          ],
        },
        legend: [
          { tone: "ink", text: `${paid} paid` },
          { tone: "signal", text: `each block is another ${paid} at API list prices` },
        ],
      },
      `My ${paid} ${name} plan did ${value} of work in ${RANGE_META["30d"].within}, at API list prices.`
    );
  }

  // 3. The pause that cost the most.
  const pause = data.insights.cacheForensics
    .filter((c) => matchesAgent(c.tool, agent))
    .flatMap((c) => (c.worstBreak?.cause === "idle_ttl" && c.worstBreak.gapMs ? [{ tool: c.tool, ...c.worstBreak, gapMs: c.worstBreak.gapMs }] : []))
    .sort((a, b) => b.lostTokens - a.lostTokens)[0];
  if (pause) {
    const { count, unit } = pauseWords(pause.gapMs);
    const away = plural(count, [unit, `${unit}s`]);
    const { name } = TOOL_META[pause.tool];
    add(
      {
        id: "pause",
        name: "Worst pause",
        figure: compact(pause.lostTokens),
        figureTone: "accent",
        claim: `tokens sent again at full price after one ${count}-${unit} break`,
        scope: scopeOf([pause.tool], within),
        visual: {
          kind: "gap",
          before: pause.prevCtx,
          after: pause.lostTokens,
          beforeText: compact(pause.prevCtx),
          gapText: away,
          afterText: compact(pause.lostTokens),
        },
        legend: [
          { tone: "signal", text: "in context before" },
          { tone: "accent", text: "sent again, not cached" },
        ],
      },
      `I left one ${name} session alone for ${away}.\n\nMy next message sent ${tokens(pause.lostTokens)} again at full price.`
    );
  }

  // 4. Where the waste came from.
  const waste = wasteFor(data, agent, "tokens");
  if (waste.waste > 0) {
    const rows = [
      ...breakCauses(data, agent, "tokens").map((c) => ({ label: CAUSE_LABEL[c.key], amount: c.amount })),
      ...(waste.recoveryWaste > 0 ? [{ label: "Failed calls", amount: waste.recoveryWaste }] : []),
    ]
      .filter((r) => r.amount > 0)
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 4);
    const share = fmtSharePct(waste.waste, waste.work);
    add(
      {
        id: "waste",
        name: "Waste",
        figure: compact(waste.waste),
        figureTone: "accent",
        claim: `tokens went to waste, ${share} of everything my agents used`,
        scope,
        visual: {
          kind: "bars",
          rows: rows.map((r, i) => ({ ...r, text: compact(r.amount), tone: i === 0 ? "accent" : "mid" })),
        },
        legend: [],
      },
      `${tokens(waste.waste)} went to waste in ${within}: ${share} of everything my coding agents used.\n\n${rows
        .map((r) => `${r.label}: ${compact(r.amount)}`)
        .join("\n")}`
    );
  }

  return cards;
}

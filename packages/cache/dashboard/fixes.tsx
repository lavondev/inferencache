import { Check } from "lucide-react";
import { useMemo, useState } from "react";
import CardStack, { type DeckCard } from "@/components/kokonutui/card-stack";
import { cn } from "@/lib/utils";
import { type ActionFix, combinedPatchText, TOOL_META } from "./model";
import { BarRows, CopyButton, Drawer, DrawerPart, DrawerTitle, Snippet, TextLink } from "./ui";
import { AgentMark } from "./visuals";

/** Coral is for waste already paid for, in tokens or dollars. Other counts stay ink. */
export const costsMoney = (fix: ActionFix) => fix.severity === "waste" && fix.spent;

export function FixDetail({ fix, onEvidence }: { fix: ActionFix; onEvidence: () => void }) {
  return (
    <>
      <DrawerTitle title={fix.title} figure={fix.figure} figureNote={fix.figureNote} alert={costsMoney(fix)} />
      <p className="mt-6 leading-relaxed text-pretty text-muted">{fix.why}</p>
      <DrawerPart title={fix.evidence.title}>
        <BarRows
          label={fix.evidence.title}
          rows={fix.evidence.rows.map((r) => ({
            key: r.key,
            label: r.label,
            mono: r.mono,
            sub: r.tool && TOOL_META[r.tool].name,
            value: r.value,
            pct: r.pct,
            alert: costsMoney(fix) && !r.rest,
          }))}
        />
      </DrawerPart>
      <DrawerPart title={fix.ruleSection ? "Add this rule" : "Run this"}>
        <Snippet title={fix.where} text={fix.snippet} copyLabel={fix.copyLabel} />
      </DrawerPart>
      <div className="mt-8">
        <TextLink onClick={onEvidence}>See the evidence</TextLink>
      </div>
    </>
  );
}

/** The face of a card: where the waste comes from, as bars that share out its height. The card's own label speaks for it, so this is spans only. */
function Evidence({ fix }: { fix: ActionFix }) {
  const alert = costsMoney(fix);
  return (
    <span aria-hidden="true" className="flex h-full flex-col bg-art px-3.5 pt-3 pb-4">
      <span className="text-[13.5px] text-muted">{fix.evidence.title}</span>
      <span className="mt-3 flex flex-1 flex-col gap-3">
        {fix.evidence.rows.map((r) => (
          <span key={r.key} className="flex flex-1 flex-col">
            <span className="flex items-center gap-1.5 text-[13px] leading-5">
              {r.tool && <AgentMark tool={r.tool} className="size-3.5 text-muted" />}
              <span className={cn("min-w-0 flex-1 truncate", r.mono && "font-mono text-[12.5px]", r.rest && "text-muted")}>{r.label}</span>
              <span className="shrink-0 font-mono text-[12.5px]">{r.value}</span>
            </span>
            <span className="mt-1 flex max-h-14 min-h-1.5 flex-1 overflow-hidden rounded-[4px] bg-ink/10">
              <span
                className={cn("rounded-[4px]", r.rest ? "bg-ink/30" : alert ? "bg-accent" : "bg-ink")}
                style={{ width: `${Math.max(2, r.pct)}%` }}
              />
            </span>
          </span>
        ))}
      </span>
    </span>
  );
}

/** The plan as a pile of cards: throw one aside to see the next, tap it to open, copy it from under the pile. */
export function FixDeck({ plan, onOpen }: { plan: readonly ActionFix[]; onOpen: (id: string) => void }) {
  const [top, setTop] = useState(plan[0]?.id);
  const cards = useMemo<DeckCard[]>(
    () =>
      plan.map((f) => ({
        id: f.id,
        title: f.title,
        subtitle: f.figureNote,
        price: f.figure,
        alert: costsMoney(f),
        art: <Evidence fix={f} />,
      })),
    [plan]
  );
  const current = plan.find((f) => f.id === top) ?? plan[0];
  if (!current) return null;
  return (
    <div className="flex flex-col items-center overflow-hidden">
      <div className="ic-dots flex w-full justify-center">
        <CardStack
          // A different set of fixes is a new pile.
          key={plan.map((f) => f.id).join()}
          cards={cards}
          onOpen={(card) => onOpen(card.id)}
          onChange={(card) => setTop(card.id)}
          className="min-h-0 pt-3 pb-5"
          deckClassName="min-h-[21rem] w-[min(16.5rem,calc(100%-3rem))]"
        />
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2.5">
        <CopyButton key={current.id} variant="primary" text={current.snippet} label={current.copyLabel} className="h-10 px-4 text-[14px]" />
        <button type="button" onClick={() => onOpen(current.id)} className="btn-quiet h-10 px-4 text-[14px]">
          Review
        </button>
      </div>
    </div>
  );
}

export function FixDrawer({
  plan,
  openId,
  onOpen,
  onEvidence,
}: {
  plan: readonly ActionFix[];
  openId: string | null;
  onOpen: (id: string | null) => void;
  onEvidence: (fix: ActionFix) => void;
}) {
  const index = plan.findIndex((f) => f.id === openId);
  const open = plan[index];
  return (
    <Drawer
      open={Boolean(open)}
      onClose={() => onOpen(null)}
      label="Fix"
      step={{ index, count: plan.length, onStep: (i) => onOpen(plan[i]?.id ?? null) }}
    >
      {open && <FixDetail fix={open} onEvidence={() => onEvidence(open)} />}
    </Drawer>
  );
}

/** Every rule in the plan as one block of text, with the ones you don't want left out. */
export function RulesDrawer({ plan, open, onClose }: { plan: readonly ActionFix[]; open: boolean; onClose: () => void }) {
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set());
  const rules = plan.filter((f) => f.ruleSection !== null);
  const patch = combinedPatchText(plan, excluded);
  return (
    <Drawer open={open} onClose={onClose} label="AGENTS.md rules">
      <DrawerTitle title="Choose the rules to copy" />
      <p className="mt-4 leading-relaxed text-muted">
        They go in <code className="font-mono text-[13px] text-ink">AGENTS.md</code> or{" "}
        <code className="font-mono text-[13px] text-ink">CLAUDE.md</code>, at the root of the repo.
      </p>
      <ul className="mt-6 border-b border-rule">
        {rules.map((f) => {
          const on = !excluded.has(f.id);
          return (
            <li key={f.id} className="border-t border-rule">
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                onClick={() =>
                  setExcluded((prev) => {
                    const next = new Set(prev);
                    if (!next.delete(f.id)) next.add(f.id);
                    return next;
                  })
                }
                className="flex w-full cursor-pointer items-center gap-3 py-3.5 text-left"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex size-5 shrink-0 items-center justify-center rounded-[6px] transition-colors",
                    on ? "bg-ink text-paper" : "ring-1 ring-ink/30 ring-inset"
                  )}
                >
                  {on && <Check className="size-3.5" strokeWidth={3} />}
                </span>
                <span className={cn(!on && "text-muted")}>{f.ruleLabel ?? f.title}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="mt-8">
        {patch ? (
          <Snippet title="AGENTS.md" text={patch} copyLabel="Copy rules" />
        ) : (
          <p className="text-muted">Pick at least one rule to see the text.</p>
        )}
      </div>
    </Drawer>
  );
}

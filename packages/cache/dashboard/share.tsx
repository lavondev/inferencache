import { Check, Copy, Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { UsageData } from "../src/usage";
import type { AgentFilter } from "./model";
import { shareCards } from "./share-cards";
import { CARD_H, CARD_W, paintCard } from "./share-paint";
import { Choice, CopyButton, DrawerPart, DrawerTitle, Note } from "./ui";

const toPng = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("No image"))), "image/png"));

/** Images of the reader's own figures, sized for a post. The cards are counted once, when this opens, so an image and its text always agree. */
export function ShareView({ data, agent }: { data: UsageData; agent: AgentFilter }) {
  const [cards] = useState(() => shareCards(data, agent));
  const [id, setId] = useState(cards[0]?.id);
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const [ready, setReady] = useState(false);
  const ref = useRef<HTMLCanvasElement>(null);
  const card = cards.find((c) => c.id === id);

  useEffect(() => {
    if (!card || !ref.current) return;
    let stale = false;
    setReady(false);
    setState("idle");
    paintCard(ref.current, card).then(
      () => !stale && setReady(true),
      () => !stale && setState("failed")
    );
    return () => {
      stale = true;
    };
  }, [card]);

  useEffect(() => {
    if (state !== "copied") return;
    const t = window.setTimeout(() => setState("idle"), 1800);
    return () => window.clearTimeout(t);
  }, [state]);

  if (!card) {
    return (
      <>
        <DrawerTitle title="Nothing to share yet" />
        <div className="mt-6">
          <Note>There is too little in this range to make an image. Pick a longer one.</Note>
        </div>
      </>
    );
  }

  const copy = () => {
    if (!ref.current) return;
    // The blob goes in as a promise: Safari only allows the copy if it starts inside the click.
    Promise.resolve()
      .then(() => navigator.clipboard.write([new ClipboardItem({ "image/png": toPng(ref.current!) })]))
      .then(
        () => setState("copied"),
        () => setState("failed")
      );
  };

  const download = async () => {
    if (!ref.current) return;
    try {
      const url = URL.createObjectURL(await toPng(ref.current));
      const a = document.createElement("a");
      a.href = url;
      a.download = `inferencache-${card.id}.png`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setState("failed");
    }
  };

  const Icon = state === "copied" ? Check : Copy;
  return (
    <>
      <DrawerTitle title="Share your numbers" />
      <p className="mt-3 text-pretty text-muted">
        Images hold counts only: no project names, paths or prompts. Nothing is posted or uploaded from here.
      </p>
      <Choice
        label="Image"
        options={cards.map((c) => ({ id: c.id, label: c.name }))}
        value={card.id}
        onChange={setId}
        className="mt-6 flex-wrap"
      />
      <canvas
        ref={ref}
        width={CARD_W}
        height={CARD_H}
        role="img"
        aria-label={`${card.figure} ${card.claim}. ${card.scope}.`}
        className="mt-3 block aspect-video w-full rounded-xl border border-rule"
      />
      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <button type="button" disabled={!ready} onClick={copy} className="btn-primary h-11 px-5 text-[15px] disabled:opacity-50">
          <Icon aria-hidden="true" className="size-4" />
          <span aria-live="polite">{state === "copied" ? "Copied" : "Copy image"}</span>
        </button>
        <button type="button" disabled={!ready} onClick={() => void download()} className="btn-quiet h-11 px-5 text-[15px] disabled:opacity-50">
          <Download aria-hidden="true" className="size-4" />
          Download PNG
        </button>
      </div>
      {state === "failed" && (
        <p role="status" className="mt-3 text-[14.5px] text-muted">
          This browser blocked the image. Try Download PNG, or take a screenshot.
        </p>
      )}
      <DrawerPart title="Text to post with it">
        <p className="whitespace-pre-wrap rounded-xl bg-wash px-4 py-3.5 text-[15px] [overflow-wrap:anywhere]">{card.caption}</p>
        <CopyButton key={card.id} text={card.caption} label="Copy text" className="mt-3" />
      </DrawerPart>
    </>
  );
}

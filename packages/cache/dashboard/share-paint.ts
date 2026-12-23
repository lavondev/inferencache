import type { ShareCard, ShareVisual, Tone } from "./share-cards";
import { SHARE_COMMAND } from "./share-cards";

/** 16:9, which X shows whole in the feed. Drawn at twice this size, so text stays sharp when the image is opened. */
export const CARD_W = 1600;
export const CARD_H = 900;
const SCALE = 2;
const PAD = 84;
const INNER = CARD_W - PAD * 2;
const SANS = '"Instrument Sans", -apple-system, "Segoe UI", sans-serif';
const MONO = '"Geist Mono", ui-monospace, Menlo, monospace';

/** Where the visual goes, and the baselines around it. */
const VISUAL = { y: 392, h: 262 };
const LEGEND_Y = 724;
const FOOT_Y = 838;

type Ctx = CanvasRenderingContext2D;
type Palette = Record<Tone | "paper" | "muted" | "rule", string>;

function readPalette(): Palette {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  const ink = v("--ink");
  return {
    paper: v("--paper"),
    muted: v("--muted"),
    rule: v("--rule"),
    ink,
    signal: v("--signal"),
    accent: v("--accent"),
    mid: `color-mix(in srgb, ${ink} 46%, ${v("--paper")})`,
    dim: `color-mix(in srgb, ${ink} 17%, ${v("--paper")})`,
  };
}

function setFont(ctx: Ctx, size: number, { weight = 400, tracking = 0, family = SANS } = {}) {
  ctx.font = `${weight} ${size}px ${family}`;
  ctx.letterSpacing = `${tracking * size}px`;
}

/** Words onto lines no wider than `max`, in the font already set. */
function wrap(ctx: Ctx, text: string, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > max) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  return line ? [...lines, line] : lines;
}

function box(ctx: Ctx, x: number, y: number, w: number, h: number, r: number, fill: string) {
  if (w <= 0 || h <= 0) return;
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
  ctx.fill();
}

function paintDots(ctx: Ctx, p: Palette, v: Extract<ShareVisual, { kind: "dots" }>) {
  const rows = 10;
  const cols = Math.ceil(v.total / rows);
  const cell = Math.min(INNER / cols, VISUAL.h / rows);
  const step = (INNER - cell) / (cols - 1);
  for (let i = 0; i < v.total; i++) {
    const col = Math.floor(i / rows);
    ctx.fillStyle = i < v.lit ? p.signal : p.dim;
    ctx.beginPath();
    ctx.arc(PAD + cell / 2 + col * step, VISUAL.y + cell / 2 + (i % rows) * cell, cell * 0.37, 0, Math.PI * 2);
    ctx.fill();
  }
}

function paintBlocks(ctx: Ctx, p: Palette, v: Extract<ShareVisual, { kind: "blocks" }>) {
  const total = v.runs.reduce((a, r) => a + r.count, 0);
  const n = Math.ceil(total - 1e-6);
  // The number of rows that leaves the biggest square blocks.
  let best = { cols: n, cell: 0 };
  for (let rows = 1; rows <= n; rows++) {
    const cols = Math.ceil(n / rows);
    const cell = Math.min(INNER / cols, VISUAL.h / rows);
    if (cell > best.cell) best = { cols, cell };
  }
  const { cols, cell } = best;
  const gap = Math.max(3, cell * 0.09);
  const side = cell - gap;
  const top = VISUAL.y + (VISUAL.h - Math.ceil(n / cols) * cell) / 2;
  for (let i = 0; i < n; i++) {
    const x = PAD + (i % cols) * cell;
    const y = top + Math.floor(i / cols) * cell;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, side, side, side * 0.12);
    ctx.clip();
    ctx.fillStyle = p.dim;
    ctx.fillRect(x, y, side, side);
    // The runs this block falls in, so a part-hour is part of a block.
    let from = 0;
    for (const run of v.runs) {
      const a = Math.max(from, i);
      const b = Math.min(from + run.count, i + 1);
      if (b > a) {
        ctx.fillStyle = p[run.tone];
        ctx.fillRect(x + (a - i) * side, y, (b - a) * side, side);
      }
      from += run.count;
    }
    ctx.restore();
  }
}

function paintBars(ctx: Ctx, p: Palette, v: Extract<ShareVisual, { kind: "bars" }>) {
  // Bars have no legend, so they may use its row as well.
  const height = LEGEND_Y + 8 - VISUAL.y;
  const row = Math.min(96, height / v.rows.length);
  const thick = row * 0.58;
  setFont(ctx, 40, { tracking: -0.015 });
  const labelW = Math.max(...v.rows.map((r) => ctx.measureText(r.label).width)) + 40;
  setFont(ctx, 40, { weight: 600, tracking: -0.02 });
  const valueW = Math.max(...v.rows.map((r) => ctx.measureText(r.text).width)) + 28;
  const most = Math.max(...v.rows.map((r) => r.amount));
  const room = INNER - labelW - valueW;
  v.rows.forEach((r, i) => {
    const y = VISUAL.y + i * row;
    const mid = y + thick / 2;
    ctx.textBaseline = "middle";
    setFont(ctx, 40, { tracking: -0.015 });
    ctx.fillStyle = i === 0 ? p.ink : p.muted;
    ctx.fillText(r.label, PAD, mid);
    const w = Math.max(6, (room * r.amount) / most);
    box(ctx, PAD + labelW, y, w, thick, 8, p[r.tone]);
    setFont(ctx, 40, { weight: 600, tracking: -0.02 });
    ctx.fillStyle = p.ink;
    ctx.fillText(r.text, PAD + labelW + w + 22, mid);
  });
  ctx.textBaseline = "alphabetic";
}

function paintGap(ctx: Ctx, p: Palette, v: Extract<ShareVisual, { kind: "gap" }>) {
  const most = Math.max(v.before, v.after);
  const w = 430;
  const floor = VISUAL.y + VISUAL.h;
  const block = (x: number, amount: number, text: string, fill: string) => {
    const h = Math.max(12, (VISUAL.h * amount) / most);
    box(ctx, x, floor - h, w, h, 14, fill);
    setFont(ctx, 72, { weight: 600, tracking: -0.04 });
    const inside = h > 110;
    ctx.fillStyle = inside ? p.paper : p.ink;
    ctx.fillText(text, x + 30, inside ? floor - 34 : floor - h - 22);
  };
  block(PAD, v.before, v.beforeText, p.signal);
  block(CARD_W - PAD - w, v.after, v.afterText, p.accent);
  const from = PAD + w + 26;
  const to = CARD_W - PAD - w - 26;
  ctx.strokeStyle = p.mid;
  ctx.lineWidth = 4;
  ctx.setLineDash([4, 14]);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(from, floor - 3);
  ctx.lineTo(to, floor - 3);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.textAlign = "center";
  setFont(ctx, 64, { weight: 600, tracking: -0.04 });
  ctx.fillStyle = p.ink;
  ctx.fillText(v.gapText, (from + to) / 2, floor - 46);
  ctx.textAlign = "left";
}

/** The Circle iC mark, from the same paths as components/Logo.tsx, without its tile. */
function paintGlyph(ctx: Ctx, p: Palette, x: number, y: number, size: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 24, size / 24);
  ctx.translate(-4.5, -4);
  ctx.lineWidth = 3.6;
  ctx.lineCap = "round";
  ctx.strokeStyle = p.ink;
  ctx.stroke(new Path2D("M 19.95 24.09 A 9 9 0 1 1 19.95 7.91"));
  ctx.strokeStyle = p.accent;
  ctx.stroke(new Path2D("M 24.99 16.31 A 9 9 0 0 1 23.79 20.5"));
  ctx.fillStyle = p.accent;
  ctx.fill(new Path2D("M 21.84 11.5 a 1.95 1.95 0 1 0 3.9 0 a 1.95 1.95 0 1 0 -3.9 0"));
  ctx.restore();
}

/** Draws a card in the dashboard's current theme. */
export async function paintCard(canvas: HTMLCanvasElement, card: ShareCard): Promise<void> {
  // A canvas falls back to a system font without a word if the page's fonts are not in yet.
  await Promise.all([
    document.fonts.load(`400 36px ${SANS}`),
    document.fonts.load(`600 36px ${SANS}`),
    document.fonts.load(`400 28px ${MONO}`),
  ]);
  canvas.width = CARD_W * SCALE;
  canvas.height = CARD_H * SCALE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't draw the image");
  const p = readPalette();
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = p.paper;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.textBaseline = "alphabetic";

  setFont(ctx, 40, { tracking: -0.015 });
  ctx.fillStyle = p.muted;
  ctx.fillText(card.scope, PAD, 112);
  if (card.sample) {
    setFont(ctx, 30, { weight: 600, tracking: -0.01 });
    const w = ctx.measureText("Sample data").width + 44;
    box(ctx, CARD_W - PAD - w, 72, w, 56, 28, p.ink);
    ctx.fillStyle = p.paper;
    ctx.fillText("Sample data", CARD_W - PAD - w + 22, 110);
  }

  // The figure takes up to half the width; what it counts sits beside it.
  let size = 236;
  setFont(ctx, size, { weight: 600, tracking: -0.055 });
  const wide = ctx.measureText(card.figure).width;
  if (wide > INNER * 0.5) size *= (INNER * 0.5) / wide;
  setFont(ctx, size, { weight: 600, tracking: -0.055 });
  ctx.fillStyle = p[card.figureTone];
  const base = 330;
  ctx.fillText(card.figure, PAD - size * 0.03, base);
  const claimX = PAD + ctx.measureText(card.figure).width + 44;
  let claim = 60;
  let lines: string[];
  do {
    setFont(ctx, claim, { weight: 600, tracking: -0.035 });
    lines = wrap(ctx, card.claim, CARD_W - PAD - claimX);
  } while (lines.length > 3 && (claim -= 4) > 36);
  ctx.fillStyle = p.ink;
  lines.forEach((line, i) => ctx.fillText(line, claimX, base - (lines.length - 1 - i) * claim * 1.08));

  const v = card.visual;
  if (v.kind === "dots") paintDots(ctx, p, v);
  else if (v.kind === "blocks") paintBlocks(ctx, p, v);
  else if (v.kind === "bars") paintBars(ctx, p, v);
  else paintGap(ctx, p, v);

  setFont(ctx, 40, { tracking: -0.015 });
  let x = PAD;
  for (const item of card.legend) {
    if (item.tone) {
      box(ctx, x, LEGEND_Y - 27, 28, 28, 6, p[item.tone]);
      x += 42;
    }
    ctx.fillStyle = p.muted;
    ctx.fillText(item.text, x, LEGEND_Y);
    x += ctx.measureText(item.text).width + 48;
  }

  ctx.fillStyle = p.rule;
  ctx.fillRect(PAD, 772, INNER, 2);
  paintGlyph(ctx, p, PAD, FOOT_Y - 35, 46);
  setFont(ctx, 42, { weight: 600, tracking: -0.03 });
  ctx.fillStyle = p.ink;
  ctx.fillText("Inferencache", PAD + 62, FOOT_Y);
  setFont(ctx, 34, { family: MONO, tracking: -0.02 });
  ctx.fillStyle = p.muted;
  ctx.textAlign = "right";
  ctx.fillText(SHARE_COMMAND, CARD_W - PAD, FOOT_Y);
  ctx.textAlign = "left";
}

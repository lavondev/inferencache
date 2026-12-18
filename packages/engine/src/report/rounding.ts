// Rounding happens once, at the report step (section 6). Each card is rounded to $10 with the
// largest-remainder method, so the cards always add up to the rounded total exactly.

export const ROUND_TO = 10;

export function roundTo(value: number, step = ROUND_TO): number {
  return Math.round(value / step) * step;
}

/**
 * Rounds non-negative values to multiples of `step` so they sum to `roundTo(Σ values)`.
 * Each value is floored, then the steps still missing go to the largest remainders
 * (ties go to the earlier value, so the result is deterministic).
 */
export function largestRemainder(values: readonly number[], step = ROUND_TO): number[] {
  const clean = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  return toTarget(clean, roundTo(clean.reduce((s, v) => s + v, 0), step), step);
}

/**
 * Rounds non-negative values to multiples of `step` that sum to `target`: floors first, then
 * steps added to the largest remainders, or taken from the smallest, as the target needs.
 */
export function toTarget(values: readonly number[], target: number, step = ROUND_TO): number[] {
  const floors = values.map((v) => Math.floor(v / step + 1e-9) * step);
  let missing = Math.round((target - floors.reduce((s, v) => s + v, 0)) / step);
  const out = [...floors];
  const byRemainder = values.map((v, i) => ({ i, rem: v - floors[i]! })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  while (missing > 0 && byRemainder.length > 0) {
    for (const { i } of byRemainder) {
      if (missing <= 0) break;
      out[i] = out[i]! + step;
      missing--;
    }
  }
  for (let k = byRemainder.length - 1; missing < 0 && k >= 0; k--) {
    const i = byRemainder[k]!.i;
    if (out[i]! >= step) {
      out[i] = out[i]! - step;
      missing++;
    }
  }
  return out;
}

/**
 * Rounds [low, high] ranges so the lows sum to the rounded total of lows, the highs sum to the
 * rounded total of highs, and every rounded low stays at or below its rounded high. The lows
 * are rounded first; the highs are the lows plus the rounded widths of the ranges.
 */
export function roundRanges(ranges: readonly [number, number][], step = ROUND_TO): { lows: number[]; highs: number[] } {
  const lows = largestRemainder(ranges.map(([l]) => l), step);
  const highTarget = roundTo(ranges.reduce((s, [, h]) => s + Math.max(0, h), 0), step);
  const widths = toTarget(
    ranges.map(([l, h]) => Math.max(0, h - Math.max(0, l))),
    Math.max(0, highTarget - lows.reduce((s, v) => s + v, 0)),
    step,
  );
  return { lows, highs: lows.map((l, i) => l + widths[i]!) };
}

// The format registry's adapter shape (section 4.3). Each adapter names the headers a real
// export writes, the real anonymized files it is tested against, and how one row becomes facts.

import type { ParsedDate } from "../date-format";
import { parseNumber, type NumberStyle } from "../numbers";
import type { Prices } from "../../pricing/table";
import type { CostFact, FormatId, Provider, RejectReason, UsageFact } from "../../model/types";

export type Row = {
  /** The cell under a header, or "" when the file has no such column or the row is short. */
  get(column: string): string;
  has(column: string): boolean;
};

export type RowContext = {
  /** Parses the adapter's date column with the format detected for the whole column. */
  date(raw: string): ParsedDate | null;
  /** The number style detected for a column. */
  style(column: string): NumberStyle;
  prices: Prices;
};

export type FactResult =
  | { kind: "usage"; fact: UsageFact }
  | { kind: "cost"; fact: CostFact }
  /** A row that only proves a day had no usage (OpenAI empty days). */
  | { kind: "coverage"; date: string }
  | { kind: "rejected"; reason: RejectReason; tokens: number }
  | { kind: "ignored" };

export type FormatAdapter = {
  id: FormatId;
  kind: "usage" | "cost" | "other";
  provider: Provider | null;
  /** Shown to the user when the file is detected. */
  label: string;
  /** Headers that must all be present, exactly as a real export writes them. */
  required: string[];
  optional: string[];
  /** Real anonymized files under fixtures/real/ this adapter is tested against. Must not be empty. */
  fixtures: string[];
  dateColumn: string | null;
  countColumns: string[];
  amountColumns: string[];
  toFacts(row: Row, ctx: RowContext): FactResult;
};

export type Read<T> = { ok: true; value: T } | { ok: false; reason: RejectReason };

/** A token or request count: blank is 0; otherwise a whole number, 0 or more, and safe. */
export function readCount(row: Row, ctx: RowContext, column: string): Read<number> {
  const raw = row.get(column).trim();
  if (raw === "") return { ok: true, value: 0 };
  const n = parseNumber(raw, ctx.style(column));
  if (n === null) return { ok: false, reason: "bad-number" };
  if (n < 0) return { ok: false, reason: "negative-tokens" };
  if (!Number.isInteger(n)) return { ok: false, reason: "fractional-tokens" };
  if (!Number.isSafeInteger(n)) return { ok: false, reason: "unsafe-integer" };
  return { ok: true, value: n };
}

/** A dollar amount: may be negative (credits). Blank is null. */
export function readAmount(row: Row, ctx: RowContext, column: string): Read<number | null> {
  const raw = row.get(column).trim();
  if (raw === "") return { ok: true, value: null };
  const n = parseNumber(raw, ctx.style(column));
  return n === null ? { ok: false, reason: "bad-number" } : { ok: true, value: n };
}

/** Best-effort token total of a row being rejected, for the 1%-of-tokens stop rule. */
export function looseTokens(row: Row, ctx: RowContext, columns: readonly string[]): number {
  let sum = 0;
  for (const c of columns) {
    const n = parseNumber(row.get(c), ctx.style(c));
    if (n !== null && n > 0 && Number.isFinite(n)) sum += n;
  }
  return sum;
}

export function cell(row: Row, column: string): string | null {
  const v = row.get(column).trim();
  return v === "" ? null : v;
}

/** Checks a value against a documented list; off-list values are recorded, never guessed. */
export function oneOf<T extends string>(
  value: string | null,
  allowed: readonly T[],
  column: string,
  unknown: string[],
): T | null {
  if (value === null) return null;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  unknown.push(`${column}=${value}`);
  return null;
}

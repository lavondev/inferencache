import { Temporal } from "temporal-polyfill";
import type { PlainDate } from "./types";

const cache = new Map<string, PlainDate>();

/** A PlainDate from an ISO date string, memoized because the same days repeat on every row. */
export function plainDate(iso: string): PlainDate {
  let d = cache.get(iso);
  if (!d) {
    d = Temporal.PlainDate.from(iso, { overflow: "reject" });
    if (cache.size > 50_000) cache.clear();
    cache.set(iso, d);
  }
  return d;
}

const isoCache = new WeakMap<PlainDate, string>();

/** A date's ISO string, cached: the polyfill's toString is slow and runs for every row. */
export function isoOf(d: PlainDate): string {
  let s = isoCache.get(d);
  if (s === undefined) {
    s = d.toString();
    isoCache.set(d, s);
  }
  return s;
}

/** A PlainDate from parts, or null when the date doesn't exist (month 13, Feb 30). */
export function dateFromParts(year: number, month: number, day: number): PlainDate | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1970 || year > 2200) return null;
  try {
    return Temporal.PlainDate.from({ year, month, day }, { overflow: "reject" });
  } catch {
    return null;
  }
}

export function addDays(iso: string, days: number): string {
  return plainDate(iso).add({ days }).toString();
}

/** Days from a to b, inclusive of both ends. */
export function daysInclusive(start: string, end: string): number {
  return plainDate(start).until(plainDate(end), { largestUnit: "days" }).days + 1;
}

export function eachDay(start: string, end: string): string[] {
  const out: string[] = [];
  let d = plainDate(start);
  const last = plainDate(end);
  while (Temporal.PlainDate.compare(d, last) <= 0) {
    out.push(d.toString());
    d = d.add({ days: 1 });
  }
  return out;
}

/** 6 and 7 are Saturday and Sunday. */
export function isWeekend(iso: string): boolean {
  return plainDate(iso).dayOfWeek >= 6;
}

export function compareIso(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Nov 1, 2026" without Intl, so output is the same in every runtime. */
export function formatDay(iso: string, withYear = true): string {
  const d = plainDate(iso);
  return `${months[d.month - 1]} ${d.day}${withYear ? `, ${d.year}` : ""}`;
}

/** "Nov 2 to Dec 1, 2026", or "Nov 2 and Dec 1, 2026" after "between". */
export function formatPeriod(start: string, end: string, joiner: "to" | "and" = "to"): string {
  const s = plainDate(start);
  const e = plainDate(end);
  return `${formatDay(start, s.year !== e.year)} ${joiner} ${formatDay(end)}`;
}

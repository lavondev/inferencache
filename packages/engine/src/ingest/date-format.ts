// Date format detection, per column and never per row (section 4.4).
//
// 1. Try each candidate format against every distinct value in the column.
// 2. Keep the formats under which every value is a valid date.
// 3. If both M/D/Y and D/M/Y survive, choose the one that makes the dates a continuous daily
//    run. If that doesn't settle it, the user is asked.
// 4. If no format survives, stop and show the values that couldn't be read.

import { dateFromParts, daysInclusive } from "../model/dates";
import type { PlainDate } from "../model/types";

export type DateFormat = "iso" | "mdy" | "dmy" | "unix-s" | "unix-ms";

export const DATE_FORMAT_LABELS: Record<DateFormat, string> = {
  iso: "ISO 8601 (2026-09-13), with or without a time and UTC offset",
  mdy: "month/day/year (9/13/2026)",
  dmy: "day/month/year (13/09/2026)",
  "unix-s": "Unix time in seconds",
  "unix-ms": "Unix time in milliseconds",
};

export type ParsedDate = { date: PlainDate; hour: number };

const ISO =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;
const SLASHED = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/;
const UNIX_S = /^\d{9,10}(?:\.0+)?$/;
const UNIX_MS = /^\d{12,13}(?:\.0+)?$/;

const MIN_EPOCH_S = Date.UTC(2000, 0, 1) / 1000;
const MAX_EPOCH_S = Date.UTC(2100, 0, 1) / 1000;

/** UTC calendar date and hour from epoch milliseconds, using only language built-ins. */
function fromEpochMs(ms: number): ParsedDate | null {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const date = dateFromParts(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  return date ? { date, hour: d.getUTCHours() } : null;
}

function parseIso(raw: string): ParsedDate | null {
  const m = ISO.exec(raw);
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss, zone] = m;
  const date = dateFromParts(Number(y), Number(mo), Number(d));
  if (!date) return null;
  const hour = hh === undefined ? 0 : Number(hh);
  const minute = mm === undefined ? 0 : Number(mm);
  const second = ss === undefined ? 0 : Number(ss);
  if (hour > 23 || minute > 59 || second > 60) return null;
  if (!zone || zone === "Z") return { date, hour };
  // RFC 3339 offset: convert to UTC, which can move the calendar day.
  const sign = zone.startsWith("-") ? -1 : 1;
  const digits = zone.slice(1).replace(":", "");
  const offsetMin = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)));
  const ms = Date.UTC(date.year, date.month - 1, date.day, hour, minute, second) - offsetMin * 60_000;
  return fromEpochMs(ms);
}

function parseSlashed(raw: string, order: "mdy" | "dmy"): ParsedDate | null {
  const m = SLASHED.exec(raw);
  if (!m) return null;
  const [, a, b, y, hh, mm, , ampm] = m;
  const year = y!.length === 2 ? 2000 + Number(y) : Number(y);
  const month = order === "mdy" ? Number(a) : Number(b);
  const day = order === "mdy" ? Number(b) : Number(a);
  const date = dateFromParts(year, month, day);
  if (!date) return null;
  let hour = hh === undefined ? 0 : Number(hh);
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (ampm.toLowerCase() === "pm" ? 12 : 0);
  }
  if (hour > 23 || (mm !== undefined && Number(mm) > 59)) return null;
  return { date, hour };
}

export function parseDate(raw: string, format: DateFormat): ParsedDate | null {
  const value = raw.trim();
  switch (format) {
    case "iso":
      return parseIso(value);
    case "mdy":
    case "dmy":
      return parseSlashed(value, format);
    case "unix-s": {
      if (!UNIX_S.test(value)) return null;
      const s = Number(value);
      return s >= MIN_EPOCH_S && s < MAX_EPOCH_S ? fromEpochMs(s * 1000) : null;
    }
    case "unix-ms": {
      if (!UNIX_MS.test(value)) return null;
      const ms = Number(value);
      return ms >= MIN_EPOCH_S * 1000 && ms < MAX_EPOCH_S * 1000 ? fromEpochMs(ms) : null;
    }
  }
}

const CANDIDATES: DateFormat[] = ["iso", "unix-s", "unix-ms", "mdy", "dmy"];

export type DateDetection =
  | { ok: true; format: DateFormat; hourly: boolean; tieBreak: boolean }
  | { ok: false; reason: "unreadable"; samples: string[] }
  | { ok: false; reason: "ambiguous"; candidates: DateFormat[]; samples: string[] };

function distinctDays(values: readonly string[], format: DateFormat): string[] {
  const days = new Set<string>();
  for (const v of values) {
    const p = parseDate(v, format);
    if (p) days.add(p.date.toString());
  }
  return [...days].sort();
}

/** True when the sorted days have no gap: an export writes every day, or every day with usage. */
function continuity(days: readonly string[]): { continuous: boolean; span: number } {
  if (days.length === 0) return { continuous: false, span: 0 };
  const span = daysInclusive(days[0]!, days[days.length - 1]!);
  return { continuous: span === days.length, span };
}

/** Detects the one format every value in the column can be read with. */
export function detectDateFormat(distinctValues: Iterable<string>, forced?: DateFormat): DateDetection {
  const values = [...distinctValues].map((v) => v.trim()).filter((v) => v !== "");
  if (values.length === 0) return { ok: true, format: forced ?? "iso", hourly: false, tieBreak: false };

  const surviving = (forced ? [forced] : CANDIDATES).filter((f) => values.every((v) => parseDate(v, f) !== null));
  const hourly = (f: DateFormat) => values.some((v) => (parseDate(v, f)?.hour ?? 0) !== 0);

  if (surviving.length === 0) {
    const unreadable = values.filter((v) => CANDIDATES.every((f) => parseDate(v, f) === null));
    return { ok: false, reason: "unreadable", samples: (unreadable.length > 0 ? unreadable : values).slice(0, 5) };
  }
  if (surviving.length === 1) return { ok: true, format: surviving[0]!, hourly: hourly(surviving[0]!), tieBreak: false };

  // Only M/D/Y and D/M/Y can both survive: every day number is 12 or less.
  const mdy = distinctDays(values, "mdy");
  const dmy = distinctDays(values, "dmy");
  if (mdy.join() === dmy.join()) return { ok: true, format: "mdy", hourly: hourly("mdy"), tieBreak: false };
  const a = continuity(mdy);
  const b = continuity(dmy);
  if (a.continuous !== b.continuous) {
    const format = a.continuous ? "mdy" : "dmy";
    return { ok: true, format, hourly: hourly(format), tieBreak: true };
  }
  return { ok: false, reason: "ambiguous", candidates: ["mdy", "dmy"], samples: values.slice(0, 5) };
}

// Ingest: uploaded files to a validated dataset (sections 4.1–4.5).
//
// Each file is read in two streaming passes over its text. The first reads the header, picks
// exactly one format adapter, and gathers what per-column detection needs: the distinct values
// of the date column and the separators used in number columns. The second turns rows into
// facts and adds them straight into a map keyed by the full grain. No pass keeps rows.

import { compareIso, daysInclusive, eachDay, isoOf } from "../model/dates";
import { addTokens, classKey, tokensFromMap } from "../model/tokens";
import type {
  Capability,
  CostFact,
  Coverage,
  Dataset,
  FileSummary,
  FormatId,
  PeriodSource,
  Provider,
  RejectReason,
  UsageFact,
} from "../model/types";
import { defaultPrices, type Prices } from "../pricing/table";
import { forEachRow } from "./csv";
import { DATE_FORMAT_LABELS, type DateDetection, type DateFormat, detectDateFormat, type ParsedDate, parseDate } from "./date-format";
import { DecodeError, decode, type Utf8Decoder } from "./decode";
import type { FormatAdapter, Row, RowContext } from "./formats/adapter";
import { CLAUDE_CODE_TEAM_MESSAGE } from "./formats/anthropic";
import { type ColumnMapping, guessMapping, guessProvider, mappedAdapter, type MappingField, missingRequired } from "./formats/mapping";
import { cleanHeader, matchingAdapters, REGISTRY } from "./formats/registry";
import { ColumnEvidence, type NumberStyle, resolveStyles } from "./numbers";
import { CostFactSchema, UsageFactSchema } from "./schema";

export type UploadedFile = { name: string; bytes: Uint8Array };

export type IngestOptions = {
  prices?: Prices;
  /** Column mappings the user confirmed, by file name. */
  mappings?: Record<string, ColumnMapping>;
  /** Date formats the user chose when M/D/Y and D/M/Y were both possible, by file name. */
  dateFormats?: Record<string, DateFormat>;
  /** A faster strict UTF-8 decoder from the host, such as the browser's TextDecoder. */
  utf8Decoder?: Utf8Decoder;
};

/** The stop rule (4.4): more than 2% of rows, or 1% of tokens, rejected. */
export const MAX_REJECTED_ROW_SHARE = 0.02;
export const MAX_REJECTED_TOKEN_SHARE = 0.01;

export type FileProblem =
  | { kind: "decode"; file: string; message: string }
  | { kind: "empty"; file: string; message: string }
  | {
      kind: "needs-mapping";
      file: string;
      message: string;
      headers: string[];
      matched: FormatId[];
      guesses: Partial<Record<MappingField, string>>;
      providerGuess: Provider | null;
    }
  | { kind: "mapping-invalid"; file: string; message: string }
  | { kind: "needs-date-format"; file: string; message: string; column: string; candidates: DateFormat[]; samples: string[] }
  | { kind: "unreadable-dates"; file: string; message: string; column: string; samples: string[] }
  | {
      kind: "too-many-rejected";
      file: string;
      message: string;
      rows: number;
      rejectedRows: number;
      rejectedTokenShare: number;
      rejected: Partial<Record<RejectReason, number>>;
    }
  | { kind: "not-an-audit-file"; file: string; message: string }
  | { kind: "truncated"; file: string; message: string };

export type IngestResult = { ok: true; dataset: Dataset } | { ok: false; problems: FileProblem[] };

type MutableUsage = { fact: UsageFact; tokens: Map<string, number> };

type FileRead = {
  summary: FileSummary;
  adapter: FormatAdapter;
  usage: Map<string, MutableUsage>;
  cost: Map<string, CostFact>;
  rowDays: Set<string>;
  hourly: boolean;
};

/** Rows read before the formats are first detected. */
const PREFIX_ROWS = 5000;

const FILE_PERIOD = /(\d{4})[-_](\d{2})[-_](\d{2})(?:_to_|-to-|_|-)(\d{4})[-_](\d{2})[-_](\d{2})/;

/** The period in a provider's file name, inclusive: `claude_api_tokens_2026_11_02_to_2026_12_01.csv`. */
export function periodFromFileName(name: string): { start: string; end: string } | null {
  const m = FILE_PERIOD.exec(name);
  if (!m) return null;
  const start = `${m[1]}-${m[2]}-${m[3]}`;
  const end = `${m[4]}-${m[5]}-${m[6]}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || start > end) return null;
  try {
    daysInclusive(start, end);
  } catch {
    return null;
  }
  return { start, end };
}

const ID_LIKE = /^(apikey_|key_|key-|sk-|sk_)/i;

function usageKey(f: UsageFact): string {
  // Concatenation rather than an array join: this runs for every row.
  return (
    isoOf(f.date) + "|" + (f.hour ?? "") + "|" + f.provider + "|" + f.account + "|" + (f.workspace ?? "") + "|" + (f.apiKey ?? "") + "|" +
    f.model + "|" + f.serviceTier + "|" + (f.contextWindow ?? "") + "|" + (f.speed ?? "") + "|" + (f.inferenceGeo ?? "") + "|" +
    (f.unknownValues.length > 0 ? f.unknownValues.join(";") : "")
  );
}

function costKey(f: CostFact): string {
  return [
    isoOf(f.date),
    f.provider,
    f.account,
    f.accountName ?? "",
    f.apiKey ?? "",
    f.model ?? "",
    f.serviceTier ?? "",
    f.contextWindow ?? "",
    f.speed ?? "",
    f.inferenceGeo ?? "",
    f.tokenClass ? classKey(f.tokenClass) : "",
    f.costType,
    f.unknownValues.join(";"),
  ].join("|");
}

function problemMessageForMapping(file: string, matched: FormatId[]): string {
  return matched.length === 0
    ? `We don't recognize the columns in ${file}. Check that it's an Anthropic or OpenAI usage or cost export, or confirm which column is which below.`
    : `The columns in ${file} fit more than one export format (${matched.join(", ")}). Confirm which column is which below.`;
}

function readFile(file: UploadedFile, prices: Prices, opts: IngestOptions): FileRead | FileProblem {
  let decoded;
  try {
    decoded = decode(file.bytes, opts.utf8Decoder);
  } catch (e) {
    return { kind: "decode", file: file.name, message: e instanceof DecodeError ? e.message : `We couldn't read ${file.name}.` };
  }
  const text = decoded.text;

  // ---- Pass 1, over the first rows only: header, format, and a first look at the date and
  // number formats. Most files are then read once; see the facts pass below.
  let headers: string[] = [];
  let adapter: FormatAdapter | null = null;
  let problem: FileProblem | null = null;
  let index = new Map<string, number>();
  const dateValues = new Set<string>();
  const evidence = new Map<string, { evidence: ColumnEvidence; kind: "count" | "amount" }>();
  let modelGuessIndex = -1;
  const modelSamples = new Set<string>();
  let dateIdx = -1;
  let numberCols: [number, ColumnEvidence][] = [];

  const scan = forEachRow(
    text,
    (cells) => {
      headers = cleanHeader(cells);
      index = new Map();
      headers.forEach((h, i) => {
        if (!index.has(h)) index.set(h, i);
      });
      const mapping = opts.mappings?.[file.name];
      if (mapping) {
        const missing = missingRequired(mapping);
        const absent = Object.values(mapping.columns).filter((c): c is string => typeof c === "string" && !index.has(c));
        if (missing.length > 0 || absent.length > 0) {
          problem = {
            kind: "mapping-invalid",
            file: file.name,
            message:
              missing.length > 0
                ? `The mapping for ${file.name} is missing: ${missing.join(", ")}.`
                : `The mapping for ${file.name} names columns the file doesn't have: ${absent.join(", ")}.`,
          };
          return;
        }
        adapter = mappedAdapter(mapping);
      } else {
        const matched = matchingAdapters(headers);
        if (matched.length === 1) adapter = matched[0]!;
        else {
          const guesses = guessMapping(headers);
          modelGuessIndex = guesses.model ? (index.get(guesses.model) ?? -1) : -1;
          problem = {
            kind: "needs-mapping",
            file: file.name,
            message: problemMessageForMapping(file.name, matched.map((a) => a.id)),
            headers,
            matched: matched.map((a) => a.id),
            guesses,
            providerGuess: null,
          };
          return;
        }
      }
      const a = adapter as FormatAdapter;
      dateIdx = a.dateColumn ? (index.get(a.dateColumn) ?? -1) : -1;
      for (const c of a.countColumns) evidence.set(c, { evidence: new ColumnEvidence(), kind: "count" });
      for (const c of a.amountColumns) evidence.set(c, { evidence: new ColumnEvidence(), kind: "amount" });
      numberCols = [...evidence.entries()]
        .map(([c, e]) => [index.get(c) ?? -1, e.evidence] as [number, ColumnEvidence])
        .filter(([i]) => i >= 0);
    },
    (cells) => {
      if (modelGuessIndex >= 0 && modelSamples.size < 50) {
        const v = cells[modelGuessIndex];
        if (v) modelSamples.add(v);
      }
      if (!adapter) return;
      if (dateIdx >= 0) {
        const v = cells[dateIdx]?.trim();
        if (v) dateValues.add(v);
      }
      for (const [i, ev] of numberCols) {
        const v = cells[i];
        if (v !== undefined && v !== "") ev.add(v);
      }
    },
    undefined,
    PREFIX_ROWS,
  );

  const found = problem as FileProblem | null;
  if (found) {
    if (found.kind === "needs-mapping") found.providerGuess = guessProvider([...modelSamples]);
    return found;
  }
  if (headers.length === 0) {
    return { kind: "empty", file: file.name, message: `${file.name} is empty. Export the file again and check that it downloaded fully.` };
  }
  const chosen = adapter as FormatAdapter | null;
  if (!chosen) return { kind: "empty", file: file.name, message: `${file.name} has no header row.` };

  // ---- Per-column detection, first on the prefix.
  const detect = (values: ReadonlySet<string>) => (chosen.dateColumn ? detectDateFormat(values, opts.dateFormats?.[file.name]) : null);
  const dateProblem = (detection: Exclude<DateDetection, { ok: true }>): FileProblem =>
    detection.reason === "ambiguous"
      ? {
          kind: "needs-date-format",
          file: file.name,
          column: chosen.dateColumn ?? "",
          candidates: detection.candidates,
          samples: detection.samples,
          message: `The dates in ${file.name} could be month/day/year or day/month/year, and the file doesn't settle which. Choose one below.`,
        }
      : {
          kind: "unreadable-dates",
          file: file.name,
          column: chosen.dateColumn ?? "",
          samples: detection.samples,
          message: `We couldn't read the dates in the ${chosen.dateColumn} column of ${file.name}, for example: ${detection.samples
            .map((s) => `"${s}"`)
            .join(", ")}. Nothing was audited, because a report on misread dates would be wrong.`,
        };
  // The prefix was the whole file when it ended before PREFIX_ROWS.
  let wholeFileSeen = scan.rows < PREFIX_ROWS;
  let detection = detect(dateValues);
  if (detection && !detection.ok && !wholeFileSeen) {
    // The first rows don't settle it; look at every row before deciding.
    dateValues.clear();
    for (const [, ev] of numberCols) ev.reset();
    forEachRow(
      text,
      () => {},
      (cells) => {
        const v = dateIdx >= 0 ? cells[dateIdx]?.trim() : undefined;
        if (v) dateValues.add(v);
        for (const [i, ev] of numberCols) {
          const c = cells[i];
          if (c !== undefined && c !== "") ev.add(c);
        }
      },
      scan.delimiter,
    );
    wholeFileSeen = true;
    detection = detect(dateValues);
  }
  if (detection && !detection.ok) return dateProblem(detection);
  let dateFormat: DateFormat | null = detection?.ok ? detection.format : null;
  let hourly = detection?.ok ? detection.hourly : false;
  let styles = resolveStyles(evidence, scan.delimiter);

  // ---- Pass 2: facts. When the first pass saw only a prefix, this pass also gathers the
  // date values and number separators of every row; if they change the detected formats, the
  // facts are read again with the final formats. Most files are read once.
  const runFacts = (collect: { dates: Set<string>; numbers: [number, ColumnEvidence][] } | null) => {
    const dateMemo = new Map<string, ParsedDate | null>();
    const format = dateFormat;
    const columnStyles = styles;
    const ctx: RowContext = {
      date(raw) {
        if (!format) return null;
        let p = dateMemo.get(raw);
        if (p === undefined) {
          p = parseDate(raw, format);
          if (dateMemo.size < 100_000) dateMemo.set(raw, p);
        }
        return p;
      },
      style: (column): NumberStyle => columnStyles.get(column) ?? "dot",
      prices,
    };
    let current: string[] = [];
    const row: Row = {
      get: (c) => {
        const i = index.get(c);
        return i === undefined ? "" : (current[i] ?? "");
      },
      has: (c) => index.has(c),
    };

    const out = {
      usage: new Map<string, MutableUsage>(),
      cost: new Map<string, CostFact>(),
      rowDays: new Set<string>(),
      rejected: {} as Partial<Record<RejectReason, number>>,
      rows: 0,
      coverageRows: 0,
      rejectedRows: 0,
      rejectedTokens: 0,
      acceptedTokens: 0,
      truncated: false,
    };
    const reject = (reason: RejectReason, tokens: number) => {
      out.rejected[reason] = (out.rejected[reason] ?? 0) + 1;
      out.rejectedRows++;
      out.rejectedTokens += tokens;
    };

    const parsed = forEachRow(
      text,
      () => {},
      (cells, issue) => {
        out.rows++;
        current = cells;
        if (collect) {
          const v = dateIdx >= 0 ? cells[dateIdx]?.trim() : undefined;
          if (v) collect.dates.add(v);
          for (const [i, ev] of collect.numbers) {
            const c = cells[i];
            if (c !== undefined && c !== "") ev.add(c);
          }
        }
        if (issue === "unclosed-quote") return reject("unclosed-quote", 0);
        if (cells.length < headers.length) return reject("too-few-columns", 0);
        if (cells.length > headers.length && cells.slice(headers.length).some((c) => c.trim() !== "")) {
          return reject("too-many-columns", 0);
        }
        const result = chosen.toFacts(row, ctx);
        switch (result.kind) {
          case "rejected":
            return reject(result.reason, result.tokens);
          case "coverage":
            out.coverageRows++;
            out.rowDays.add(result.date);
            return;
          case "ignored":
            return;
          case "usage": {
            const f = result.fact;
            out.rowDays.add(isoOf(f.date));
            for (const t of f.tokens) out.acceptedTokens += t.count;
            const key = usageKey(f);
            const existing = out.usage.get(key);
            if (existing) {
              addTokens(existing.tokens, f.tokens);
              existing.fact.webSearches += f.webSearches;
              existing.fact.requests =
                existing.fact.requests === null || f.requests === null ? null : existing.fact.requests + f.requests;
            } else {
              const tokens = new Map<string, number>();
              addTokens(tokens, f.tokens);
              out.usage.set(key, { fact: { ...f, unknownValues: [...f.unknownValues] }, tokens });
            }
            return;
          }
          case "cost": {
            const f = result.fact;
            out.rowDays.add(isoOf(f.date));
            const key = costKey(f);
            const existing = out.cost.get(key);
            if (existing) {
              existing.amountUsd += f.amountUsd;
              existing.quantity = existing.quantity === null || f.quantity === null ? null : existing.quantity + f.quantity;
            } else out.cost.set(key, { ...f });
            return;
          }
        }
      },
      scan.delimiter,
    );
    out.truncated = parsed.truncated;
    return out;
  };

  let pass;
  if (wholeFileSeen) pass = runFacts(null);
  else {
    const fullEvidence = new Map([...evidence.entries()].map(([c, e]) => [c, { evidence: new ColumnEvidence(), kind: e.kind }]));
    const collect = {
      dates: new Set<string>(),
      numbers: [...fullEvidence.entries()]
        .map(([c, e]) => [index.get(c) ?? -1, e.evidence] as [number, ColumnEvidence])
        .filter(([i]) => i >= 0),
    };
    pass = runFacts(collect);
    const final = detect(collect.dates);
    if (final && !final.ok) return dateProblem(final);
    const finalStyles = resolveStyles(fullEvidence, scan.delimiter);
    const finalFormat = final?.ok ? final.format : null;
    const finalHourly = final?.ok ? final.hourly : false;
    const stylesChanged = [...finalStyles.entries()].some(([c, st]) => styles.get(c) !== st);
    if (finalFormat !== dateFormat || finalHourly !== hourly || stylesChanged) {
      dateFormat = finalFormat;
      hourly = finalHourly;
      styles = finalStyles;
      pass = runFacts(null);
    }
  }
  const { usage, cost, rowDays, rejected, rows, coverageRows, rejectedRows, rejectedTokens, acceptedTokens } = pass;
  if (!hourly) for (const u of usage.values()) u.fact.hour = null;
  // Facts at different hours are one fact at daily grain.
  if (!hourly && usage.size > 0) {
    const merged = new Map<string, MutableUsage>();
    for (const u of usage.values()) {
      const key = usageKey(u.fact);
      const existing = merged.get(key);
      if (existing) {
        for (const [k, n] of u.tokens) existing.tokens.set(k, (existing.tokens.get(k) ?? 0) + n);
        existing.fact.webSearches += u.fact.webSearches;
        existing.fact.requests =
          existing.fact.requests === null || u.fact.requests === null ? null : existing.fact.requests + u.fact.requests;
      } else merged.set(key, u);
    }
    usage.clear();
    for (const [k, v] of merged) usage.set(k, v);
  }

  const warnings = [...decoded.warnings];
  // A file cut off mid-row is missing an unknown amount of data after the cut, so the audit
  // stops rather than report on part of it (DECISIONS.md).
  if (pass.truncated) {
    return {
      kind: "truncated",
      file: file.name,
      message: `${file.name} looks cut off: its last row stops part-way and the file doesn't end with a line break. Download the export again; nothing was audited, because the rest of the period may be missing.`,
    };
  }

  if (rows > 0 && chosen.kind !== "other") {
    const totalTokens = acceptedTokens + rejectedTokens;
    const rowShare = rejectedRows / rows;
    const tokenShare = totalTokens > 0 ? rejectedTokens / totalTokens : 0;
    if (rowShare > MAX_REJECTED_ROW_SHARE || tokenShare > MAX_REJECTED_TOKEN_SHARE) {
      const reasons = Object.entries(rejected)
        .sort((a, b) => b[1] - a[1])
        .map(([r, n]) => `${n} ${r.replace(/-/g, " ")}`)
        .join(", ");
      return {
        kind: "too-many-rejected",
        file: file.name,
        rows,
        rejectedRows,
        rejectedTokenShare: tokenShare,
        rejected,
        message: `We couldn't read ${rejectedRows} of ${rows} rows in ${file.name} (${reasons}). That's more than the ${
          MAX_REJECTED_ROW_SHARE * 100
        }% of rows or ${MAX_REJECTED_TOKEN_SHARE * 100}% of tokens we allow, so the audit stopped instead of reporting on part of the file.`,
      };
    }
  }

  // ---- The file's period: empty-day rows, then the file name, then the facts (4.5).
  const days = [...rowDays].sort(compareIso);
  const fromName = periodFromFileName(file.name);
  let periodStart: string | null = null;
  let periodEnd: string | null = null;
  let periodSource: PeriodSource = "none";
  if (coverageRows > 0 && days.length > 0) {
    periodStart = days[0]!;
    periodEnd = days[days.length - 1]!;
    periodSource = "empty-day-rows";
  } else if (fromName) {
    periodStart = fromName.start;
    periodEnd = fromName.end;
    periodSource = "file-name";
    if (days.length > 0 && (days[0]! < fromName.start || days[days.length - 1]! > fromName.end)) {
      periodStart = days[0]! < fromName.start ? days[0]! : fromName.start;
      periodEnd = days[days.length - 1]! > fromName.end ? days[days.length - 1]! : fromName.end;
      warnings.push(`${file.name} has rows outside the dates in its name, so the period was widened to cover them.`);
    }
  } else if (days.length > 0) {
    periodStart = days[0]!;
    periodEnd = days[days.length - 1]!;
    periodSource = "facts";
  }

  const hasLineItems = [...cost.values()].some((f) => f.model !== null);
  const summary: FileSummary = {
    name: file.name,
    format: chosen.id,
    kind: chosen.kind,
    provider: chosen.provider,
    encoding: decoded.encoding,
    delimiter: scan.delimiter,
    dateFormat: dateFormat ? DATE_FORMAT_LABELS[dateFormat] : null,
    rows,
    coverageRows,
    rejected,
    periodStart,
    periodEnd,
    periodSource,
    costGrain: chosen.kind === "cost" ? (hasLineItems ? "line-item" : "day") : null,
    mappingConfirmed: chosen.id === "mapped-usage",
    warnings,
  };
  return { summary, adapter: chosen, usage, cost, rowDays, hourly };
}

const SOURCE_RANK: Record<PeriodSource, number> = { "empty-day-rows": 3, "file-name": 2, facts: 1, none: 0 };

function finalizeUsage(m: MutableUsage): UsageFact {
  return { ...m.fact, tokens: tokensFromMap(m.tokens) };
}

/** Turns OpenAI line items into usage facts when no usage file was uploaded (cost-only audit). */
function usageFromLineItems(cost: readonly CostFact[]): UsageFact[] {
  const out = new Map<string, MutableUsage>();
  for (const c of cost) {
    if (c.provider !== "openai" || c.model === null || c.tokenClass === null || c.quantity === null) continue;
    const fact: UsageFact = {
      date: c.date,
      hour: null,
      provider: "openai",
      account: c.account,
      workspace: null,
      apiKey: c.apiKey,
      model: c.model,
      // The cost file has no batch flag or tier (4.3).
      serviceTier: "unknown",
      contextWindow: null,
      speed: null,
      inferenceGeo: null,
      tokens: [{ ...c.tokenClass, count: c.quantity }],
      requests: null,
      webSearches: 0,
      unknownValues: [],
    };
    const key = usageKey(fact);
    const existing = out.get(key);
    if (existing) addTokens(existing.tokens, fact.tokens);
    else {
      const tokens = new Map<string, number>();
      addTokens(tokens, fact.tokens);
      out.set(key, { fact, tokens });
    }
  }
  return [...out.values()].map(finalizeUsage);
}

function assemble(reads: FileRead[], notices: string[]): Dataset {
  // Several files of one format: merge, and drop day buckets a file already counted (4.3).
  // Within a format, richer files go first (cost grouped by line item before ungrouped cost),
  // then earlier periods.
  const groups = new Map<FormatId, FileRead[]>();
  for (const r of reads) groups.set(r.adapter.id, [...(groups.get(r.adapter.id) ?? []), r]);

  const usage = new Map<string, MutableUsage>();
  const cost = new Map<string, CostFact>();
  let duplicateDayRows = 0;
  for (const files of groups.values()) {
    files.sort(
      (a, b) =>
        (b.summary.costGrain === "line-item" ? 1 : 0) - (a.summary.costGrain === "line-item" ? 1 : 0) ||
        compareIso(a.summary.periodStart ?? "", b.summary.periodStart ?? "") ||
        compareIso(a.summary.name, b.summary.name),
    );
    const claimed = new Set<string>();
    for (const f of files) {
      for (const [key, u] of f.usage) {
        if (claimed.has(u.fact.date.toString())) {
          duplicateDayRows++;
          continue;
        }
        const existing = usage.get(key);
        if (existing) {
          for (const [k, n] of u.tokens) existing.tokens.set(k, (existing.tokens.get(k) ?? 0) + n);
          existing.fact.webSearches += u.fact.webSearches;
          existing.fact.requests =
            existing.fact.requests === null || u.fact.requests === null ? null : existing.fact.requests + u.fact.requests;
        } else usage.set(key, { fact: { ...u.fact }, tokens: new Map(u.tokens) });
      }
      for (const [key, c] of f.cost) {
        if (claimed.has(c.date.toString())) {
          duplicateDayRows++;
          continue;
        }
        const existing = cost.get(key);
        if (existing) {
          existing.amountUsd += c.amountUsd;
          existing.quantity = existing.quantity === null || c.quantity === null ? null : existing.quantity + c.quantity;
        } else cost.set(key, { ...c });
      }
      const covered =
        f.summary.periodStart && f.summary.periodEnd ? eachDay(f.summary.periodStart, f.summary.periodEnd) : [...f.rowDays];
      for (const d of covered) claimed.add(d);
    }
  }

  let usageFacts = [...usage.values()].map(finalizeUsage);
  const costFacts = [...cost.values()];
  const usageFromCost = usageFacts.length === 0 && costFacts.some((c) => c.quantity !== null && c.model !== null);
  if (usageFromCost) usageFacts = usageFromLineItems(costFacts);

  for (const f of usageFacts) {
    const check = UsageFactSchema.safeParse(f);
    if (!check.success) throw new Error(`Invalid usage fact from ingest: ${check.error.message}`);
  }
  for (const f of costFacts) {
    const check = CostFactSchema.safeParse(f);
    if (!check.success) throw new Error(`Invalid cost fact from ingest: ${check.error.message}`);
  }

  // ---- Capabilities (4.5).
  const usageReads = reads.filter((r) => r.adapter.kind === "usage");
  const caps = new Set<Capability>();
  if (usageFacts.some((f) => f.tokens.some((t) => t.count > 0))) caps.add("hasTokenUsage");
  if (usageFacts.length > 0 && usageFacts.every((f) => f.requests !== null)) caps.add("hasRequestCounts");
  if (reads.some((r) => r.hourly && r.adapter.kind === "usage")) caps.add("hasHourly");
  if (usageReads.some((r) => r.adapter.id === "anthropic-console-usage" || r.adapter.id === "openai-activity")) {
    caps.add("hasServiceTier");
  }
  if (usageReads.some((r) => r.adapter.id === "anthropic-console-usage")) {
    caps.add("hasContextWindow");
    caps.add("hasSpeed");
  }
  const keys = usageFacts.map((f) => f.apiKey).filter((k): k is string => k !== null);
  if (keys.length > 0 && keys.some((k) => !ID_LIKE.test(k))) caps.add("hasKeyNames");
  if (costFacts.length > 0) caps.add("hasBilledCost");
  if (costFacts.some((c) => c.tokenClass !== null)) caps.add("hasLineItems");

  // ---- Coverage and period (4.5).
  const withPeriod = reads.filter((r) => r.summary.periodStart && r.summary.periodEnd);
  let periodStart: string | null = null;
  let periodEnd: string | null = null;
  let periodSource: PeriodSource = "none";
  for (const r of withPeriod) {
    if (periodStart === null || r.summary.periodStart! < periodStart) periodStart = r.summary.periodStart!;
    if (periodEnd === null || r.summary.periodEnd! > periodEnd) periodEnd = r.summary.periodEnd!;
    if (SOURCE_RANK[r.summary.periodSource] > SOURCE_RANK[periodSource]) periodSource = r.summary.periodSource;
  }
  const coveredDays = new Set<string>();
  for (const r of withPeriod) for (const d of eachDay(r.summary.periodStart!, r.summary.periodEnd!)) coveredDays.add(d);
  const missingDays = periodStart && periodEnd ? eachDay(periodStart, periodEnd).filter((d) => !coveredDays.has(d)) : [];
  const rejected: Partial<Record<RejectReason, number>> = {};
  let rejectedRows = 0;
  for (const r of reads) {
    for (const [reason, n] of Object.entries(r.summary.rejected) as [RejectReason, number][]) {
      rejected[reason] = (rejected[reason] ?? 0) + n;
      rejectedRows += n;
    }
  }
  const usageDays = new Set(usageFacts.filter((f) => f.tokens.some((t) => t.count > 0)).map((f) => f.date.toString()));
  const coverage: Coverage = {
    periodStart,
    periodEnd,
    periodDays: periodStart && periodEnd ? daysInclusive(periodStart, periodEnd) : 0,
    periodSource,
    daysWithUsage: usageDays.size,
    missingDays,
    rows: reads.reduce((s, r) => s + r.summary.rows, 0),
    rejected,
    rejectedRows,
    duplicateDayRows,
  };

  const accountNames: Record<string, string> = {};
  for (const c of costFacts) if (c.accountName) accountNames[c.account] = c.accountName;

  const providers = [...new Set<Provider>([...usageFacts.map((f) => f.provider), ...costFacts.map((c) => c.provider), ...reads.map((r) => r.summary.provider).filter((p): p is Provider => p !== null)])].sort();

  return {
    providers,
    usage: usageFacts,
    cost: costFacts,
    usageFromCost,
    capabilities: [...caps].sort(),
    coverage,
    files: reads.map((r) => r.summary),
    accountNames,
    mappingConfirmed: reads.some((r) => r.summary.mappingConfirmed),
    notices,
  };
}

/** Reads uploaded files into one dataset, or explains what stopped it. */
export function ingest(files: readonly UploadedFile[], opts: IngestOptions = {}): IngestResult {
  const prices = opts.prices ?? defaultPrices;
  const problems: FileProblem[] = [];
  const reads: FileRead[] = [];
  const notices: string[] = [];
  for (const file of files) {
    const r = readFile(file, prices, opts);
    if ("kind" in r) problems.push(r);
    else if (r.adapter.id === "anthropic-claude-code-team") notices.push(`${file.name}: ${CLAUDE_CODE_TEAM_MESSAGE}`);
    else reads.push(r);
  }
  if (problems.length > 0) return { ok: false, problems };
  if (reads.length === 0) {
    const name = files[0]?.name ?? "This file";
    return {
      ok: false,
      problems: [
        notices.length > 0
          ? { kind: "not-an-audit-file", file: name, message: CLAUDE_CODE_TEAM_MESSAGE }
          : { kind: "empty", file: name, message: "No file was uploaded." },
      ],
    };
  }
  return { ok: true, dataset: assemble(reads, notices) };
}

export { REGISTRY };

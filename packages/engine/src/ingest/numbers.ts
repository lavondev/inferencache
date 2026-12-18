// Locale-aware number parsing (section 4.4). Separators are detected per column, not per row:
// `1,234.5`, `1.234,5` and `1 234,5` are all read correctly, and `1,234` means one thousand
// two hundred thirty-four in one file and one point two three four in another.
//
// Provider quirks handled here: counts written as decimals (`16.0`) and zero written in
// scientific notation (`0E-6176`).

export type NumberStyle = "dot" | "comma";

/** What one value says about its column's decimal separator. */
export type Evidence = "dot" | "comma" | "either" | "none" | "invalid";

const GROUP_CHARS = /[   ']/g;
const PLAIN = /^[+-]?\d+$/;
const DOT_DECIMAL = /^[+-]?\d+\.\d+$/;
const SCI = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)[eE][+-]?\d+$/;

export function evidenceOf(raw: string): Evidence {
  const v = raw.trim();
  if (v === "") return "none";
  if (PLAIN.test(v)) return "none";
  if (SCI.test(v)) return v.includes(",") ? "comma" : v.includes(".") ? "dot" : "none";
  const spaced = v.replace(GROUP_CHARS, "");
  const hasSpaceGroups = spaced.length !== v.length;
  if (!/^[+-]?[\d.,]+$/.test(spaced)) return "invalid";
  const dots = (spaced.match(/\./g) ?? []).length;
  const commas = (spaced.match(/,/g) ?? []).length;
  if (dots > 0 && commas > 0) return spaced.lastIndexOf(".") > spaced.lastIndexOf(",") ? "dot" : "comma";
  // Several of the same separator can only be grouping.
  if (dots > 1) return "comma";
  if (commas > 1) return "dot";
  // With spaces doing the grouping, a single separator is the decimal one.
  if (hasSpaceGroups) return dots === 1 ? "dot" : commas === 1 ? "comma" : "none";
  if (dots === 1) return /^[+-]?\d{1,3}\.\d{3}$/.test(spaced) ? "either" : "dot";
  if (commas === 1) return /^[+-]?\d{1,3},\d{3}$/.test(spaced) ? "either" : "comma";
  return "none";
}

/** Parses one value under a style. Returns null when it isn't a number in that style. */
export function parseNumber(raw: string, style: NumberStyle): number | null {
  // Fast paths for the common cases: plain whole numbers, and `16.0`-style decimals.
  if (PLAIN.test(raw)) return Number(raw);
  if (style === "dot" && DOT_DECIMAL.test(raw)) return Number(raw);
  let v = raw.trim();
  if (v === "") return null;
  if (SCI.test(v)) {
    const n = Number(style === "comma" ? v.replace(",", ".") : v);
    return Number.isFinite(n) ? n : null;
  }
  const decimal = style === "dot" ? "." : ",";
  const group = style === "dot" ? "," : ".";
  v = v.replace(GROUP_CHARS, (c) => (c === "'" || c === " " || c === " " || c === " " ? group : c));
  if (v.includes(group)) {
    const escaped = group === "." ? "\\." : ",";
    const dec = decimal === "." ? "\\." : ",";
    if (!new RegExp(`^[+-]?\\d{1,3}(${escaped}\\d{3})+(${dec}\\d+)?$`).test(v)) return null;
    v = v.split(group).join("");
  }
  if (decimal === ",") v = v.replace(",", ".");
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Tallies evidence for one column as rows stream past. */
export class ColumnEvidence {
  dot = 0;
  comma = 0;
  eitherWithDot = 0;
  eitherWithComma = 0;

  reset(): void {
    this.dot = this.comma = this.eitherWithDot = this.eitherWithComma = 0;
  }

  add(raw: string): void {
    // Most cells are plain whole numbers, which say nothing about separators.
    if (PLAIN.test(raw)) return;
    const e = evidenceOf(raw);
    if (e === "dot") this.dot++;
    else if (e === "comma") this.comma++;
    else if (e === "either") {
      if (raw.includes(".")) this.eitherWithDot++;
      else this.eitherWithComma++;
    }
  }

  decisive(): NumberStyle | null {
    if (this.dot === 0 && this.comma === 0) return null;
    return this.dot >= this.comma ? "dot" : "comma";
  }
}

/**
 * Chooses a style for each column. Columns with decisive values use them. Ambiguous count
 * columns use the style that makes every value a whole number. Ambiguous amount columns
 * follow the rest of the file, then the delimiter (European Excel saves with `;`).
 */
export function resolveStyles(
  columns: ReadonlyMap<string, { evidence: ColumnEvidence; kind: "count" | "amount" }>,
  delimiter: string,
): Map<string, NumberStyle> {
  let dot = 0;
  let comma = 0;
  for (const { evidence } of columns.values()) {
    dot += evidence.dot;
    comma += evidence.comma;
  }
  const fileStyle: NumberStyle | null = dot === 0 && comma === 0 ? null : dot >= comma ? "dot" : "comma";
  const fallback: NumberStyle = fileStyle ?? (delimiter === ";" ? "comma" : "dot");

  const out = new Map<string, NumberStyle>();
  for (const [name, { evidence, kind }] of columns) {
    const decisive = evidence.decisive();
    if (decisive) out.set(name, decisive);
    else if (kind === "count" && evidence.eitherWithDot > 0 && evidence.eitherWithComma === 0) out.set(name, "comma");
    else if (kind === "count" && evidence.eitherWithComma > 0 && evidence.eitherWithDot === 0) out.set(name, "dot");
    else out.set(name, fallback);
  }
  return out;
}

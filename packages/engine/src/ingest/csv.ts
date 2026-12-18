// 4.2 Parse: text to cells with Papa Parse, one row at a time.
//
// Rows are never collected into an array: each row is handed to a callback and dropped, so
// memory stays flat however long the file is (section 4.2).

import Papa, { type ParseConfig } from "papaparse";

export type RowIssue = "unclosed-quote";

export type ParseSummary = {
  delimiter: string;
  /** Data rows seen, not counting the header. */
  rows: number;
  /** The text doesn't end with a line break and its last row is short: likely cut off. */
  truncated: boolean;
};

const DELIMITERS = [",", ";", "\t", "|"];

/** Excel writes `sep=;` as the first line when asked to; it names the delimiter. */
function excelSepLine(text: string): { delimiter: string; rest: string } | null {
  const m = /^sep=(.)\r?\n/.exec(text);
  return m ? { delimiter: m[1]!, rest: text.slice(m[0].length) } : null;
}

/**
 * Calls `onHeader` with the first non-empty row, then `onRow` with every later row and its
 * parse issue, if any. Returns the delimiter and row count.
 */
export function forEachRow(
  text: string,
  onHeader: (cells: string[]) => void,
  onRow: (cells: string[], issue: RowIssue | null) => void,
  forcedDelimiter?: string,
  /** Stop after this many data rows. */
  preview?: number,
): ParseSummary {
  let input = text;
  let delimiter = forcedDelimiter;
  const sep = excelSepLine(input);
  if (sep) {
    input = sep.rest;
    delimiter = delimiter ?? sep.delimiter;
  }

  let header: string[] | null = null;
  let rows = 0;
  let lastLength = 0;
  let detected = delimiter ?? ",";

  const config: ParseConfig = {
    header: false,
    dynamicTyping: false,
    // Truly empty lines are skipped by Papa; rows of empty cells are skipped below, which is
    // cheaper than Papa's "greedy" mode (it joins every row to test it).
    skipEmptyLines: true,
    delimitersToGuess: DELIMITERS,
    step: (result) => {
      detected = result.meta.delimiter;
      const cells = result.data;
      if (header === null) {
        header = cells;
        onHeader(cells);
        return;
      }
      let blank = true;
      for (const c of cells) {
        if (c.trim() !== "") {
          blank = false;
          break;
        }
      }
      if (blank) return;
      rows++;
      lastLength = cells.length;
      const quoteError = result.errors.some((e) => e.type === "Quotes");
      onRow(cells, quoteError ? "unclosed-quote" : null);
    },
  };
  if (delimiter !== undefined) config.delimiter = delimiter;
  if (preview !== undefined) {
    // Papa's preview counts the header row too. Hand it only the first lines: given the whole
    // text, Papa still does work proportional to its length. Quoted line breaks can make the
    // cut land early, which only shortens the preview.
    config.preview = preview + 1;
    let at = -1;
    for (let n = 0; n < preview + 2; n++) {
      at = input.indexOf("\n", at + 1);
      if (at === -1) break;
    }
    if (at !== -1) input = input.slice(0, at + 1);
  }
  Papa.parse(input, config);

  const headerLength = (header as string[] | null)?.length ?? 0;
  // Checked by hand from the end: a regex anchored at $ would scan the whole text.
  let end = input.length - 1;
  while (end >= 0 && (input[end] === " " || input[end] === "\t")) end--;
  const endsWithBreak = end >= 0 && (input[end] === "\n" || input[end] === "\r");
  return { delimiter: detected, rows, truncated: rows > 0 && !endsWithBreak && lastLength < headerLength };
}

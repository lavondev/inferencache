// Layer 4: metamorphic tests. Shuffling rows, splitting one row into two, another delimiter or
// date format, unknown columns, or converting the file to UTF-16 must not change the report.
// Renaming every key to a neutral name must turn batch savings into questions, not make them
// vanish.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { UploadedFile } from "../src";
import { ADVERSARIAL, REAL, REAL_FILES, cardSummary, run } from "./helpers";

const read = (dir: string, name: string) => readFileSync(join(dir, name), "utf8");
const file = (name: string, content: string): UploadedFile => ({ name, bytes: new Uint8Array(Buffer.from(content, "utf8")) });

function lines(csv: string): { header: string; rows: string[] } {
  const all = csv.replace(/\r\n/g, "\n").trimEnd().split("\n");
  return { header: all[0]!, rows: all.slice(1) };
}
const join_ = (header: string, rows: string[], eol = "\n") => [header, ...rows].join(eol) + eol;

function seededShuffle<T>(items: T[], seed = 7): T[] {
  const out = [...items];
  let x = seed;
  for (let i = out.length - 1; i > 0; i--) {
    x = (x * 1103515245 + 12345) % 2147483648;
    const k = x % (i + 1);
    [out[i], out[k]] = [out[k]!, out[i]!];
  }
  return out;
}

function utf16(content: string, littleEndian: boolean): Uint8Array {
  const out = new Uint8Array(2 + content.length * 2);
  out[0] = littleEndian ? 0xff : 0xfe;
  out[1] = littleEndian ? 0xfe : 0xff;
  for (let i = 0; i < content.length; i++) {
    const c = content.charCodeAt(i);
    out[2 + 2 * i] = littleEndian ? c & 0xff : c >> 8;
    out[3 + 2 * i] = littleEndian ? c >> 8 : c & 0xff;
  }
  return out;
}

const PROBES = ["probe-dmy-dates.csv", "probe-partly-batched.csv", "probe-coding-agent.csv", "probe-live-endpoints.csv"];

describe.each(PROBES)("metamorphic: %s", (name) => {
  const original = read(ADVERSARIAL, name);
  const { header, rows } = lines(original);
  const baseline = cardSummary(run([file(name, original)]).report);
  const same = (content: string | Uint8Array, as = name) =>
    expect(cardSummary(run([typeof content === "string" ? file(as, content) : { name: as, bytes: content }]).report)).toEqual(baseline);

  it("shuffling rows", () => same(join_(header, seededShuffle(rows))));

  it("splitting one row into two", () => {
    const cols = rows[0]!.split(",");
    const a = cols.map((c, i) => (i >= 6 && i <= 11 ? String(Math.floor(Number(c) / 3)) : c));
    const b = cols.map((c, i) => (i >= 6 && i <= 11 ? String(Number(c) - Math.floor(Number(c) / 3)) : c));
    same(join_(header, [a.join(","), b.join(","), ...rows.slice(1)]));
  });

  it("another delimiter (; and tab)", () => {
    same(join_(header.replaceAll(",", ";"), rows.map((r) => r.replaceAll(",", ";"))));
    same(join_(header.replaceAll(",", "\t"), rows.map((r) => r.replaceAll(",", "\t"))));
  });

  it("another date format", () => {
    if (name === "probe-dmy-dates.csv") {
      // D/M/Y → ISO
      same(join_(header, rows.map((r) => r.replace(/^(\d{1,2})\/(\d{2})\/(\d{4})/, (_, d, m, y) => `${y}-${m}-${String(d).padStart(2, "0")}`))));
    } else {
      // ISO → M/D/Y and → D.M.Y
      same(join_(header, rows.map((r) => r.replace(/^(\d{4})-(\d{2})-(\d{2})/, (_, y, m, d) => `${Number(m)}/${Number(d)}/${y}`))));
      same(join_(header, rows.map((r) => r.replace(/^(\d{4})-(\d{2})-(\d{2})/, (_, y, m, d) => `${d}.${m}.${y}`))));
    }
  });

  it("adding unknown columns", () => same(join_(`${header},note,region`, rows.map((r, i) => `${r},row ${i},eu`))));

  it("converting to UTF-16 (LE and BE) and Windows line endings", () => {
    same(utf16(original, true));
    same(utf16(original, false));
    same(join_(header, rows, "\r\n"));
  });
});

describe("metamorphic: the real OpenAI exports", () => {
  for (const name of [REAL_FILES.openaiActivity, REAL_FILES.openaiLineItems]) {
    const original = read(REAL, name);
    const { header, rows } = lines(original);
    const baseline = run([file(name, original)]).report;

    it(`${name}: shuffled rows, extra column, UTF-16 give the same report`, () => {
      for (const variant of [join_(header, seededShuffle(rows)), join_(`${header},extra`, rows.map((r) => `${r},x`))]) {
        expect(cardSummary(run([file(name, variant)]).report)).toEqual(cardSummary(baseline));
      }
      expect(cardSummary(run([{ name, bytes: utf16(original, true) }]).report)).toEqual(cardSummary(baseline));
    });
  }
});

describe("metamorphic: renaming keys turns batch savings into questions", () => {
  for (const name of ["probe-dmy-dates.csv", "probe-partly-batched.csv"]) {
    const original = read(ADVERSARIAL, name);
    const before = run([file(name, original)]).report;
    const saved = before.savings.find((c) => c.checkId === "batch")!;

    it(`${name}: neutral names give a batch question worth the same`, () => {
      const renamed = original.replace(/nightly-sync|nightly-enrichment/g, "service-a");
      const after = run([file(name, renamed)]).report;
      expect(after.savings.filter((c) => c.checkId === "batch")).toEqual([]);
      const q = after.questions.find((x) => x.checkId === "batch")!;
      expect(q.question).toBe("Can service-a wait up to a few hours for its results?");
      expect([q.lowUsd, q.highUsd]).toEqual([saved.lowUsd, saved.highUsd]);
    });

    it(`${name}: id-like keys give a naming question, and naming it restores the saving`, () => {
      const renamed = original.replace(/nightly-sync|nightly-enrichment/g, "apikey_01AbCdEfGhIjKlMn");
      const after = run([file(name, renamed)]);
      expect(after.report.savings.filter((c) => c.checkId === "batch")).toEqual([]);
      const q = after.report.questions.find((x) => x.checkId === "name-job")!;
      expect(q.answerType).toBe("name");
      expect(q.highUsd).toBe(saved.highUsd);
      const labelled = run([file(name, renamed)], { labels: { [q.jobId]: "nightly-batch-sync" } }).report;
      const restored = labelled.savings.find((c) => c.checkId === "batch")!;
      expect([restored.lowUsd, restored.highUsd]).toEqual([saved.lowUsd, saved.highUsd]);
    });
  }
});

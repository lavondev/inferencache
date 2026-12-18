import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FEATURE_CATEGORIES, FEATURES } from "./features";

const APP = join(__dirname, "..", "app");

describe("features catalog", () => {
  it("has unique ids", () => {
    const ids = FEATURES.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("references known categories and every category has features", () => {
    const known = new Set(FEATURE_CATEGORIES.map((c) => c.id));
    for (const f of FEATURES) expect(known.has(f.category), f.id).toBe(true);
    for (const c of FEATURE_CATEGORIES) {
      expect(FEATURES.some((f) => f.category === c.id), c.id).toBe(true);
    }
  });

  it("has non-empty copy", () => {
    for (const f of FEATURES) {
      for (const key of ["title", "whatItDoes", "usefulFor", "details", "since"] as const) {
        expect(f[key].trim().length, `${f.id}.${key}`).toBeGreaterThan(0);
      }
    }
  });

  it("links only to existing pages and anchors", () => {
    for (const f of FEATURES) {
      if (!f.docsHref) continue;
      const [path, hash] = f.docsHref.split("#");
      const page = join(APP, path, "page.tsx");
      expect(existsSync(page), `${f.id}: ${page}`).toBe(true);
      if (hash) expect(readFileSync(page, "utf8"), `${f.id}: #${hash}`).toContain(`id="${hash}"`);
    }
  });
});

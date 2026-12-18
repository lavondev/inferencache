// Section 3: the engine's compiler settings reject platform APIs. A file that uses fetch,
// document or process doesn't compile under packages/engine/tsconfig.json.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "./helpers";

describe("the compiler rejects platform APIs in the engine", () => {
  it("fetch, document and process don't compile under the engine's tsconfig", () => {
    const dir = mkdtempSync(join(tmpdir(), "engine-guard-"));
    try {
      writeFileSync(join(dir, "probe.ts"), "export const a = fetch;\nexport const b = document;\nexport const c = process.env;\n");
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify({ extends: join(ROOT, "packages/engine/tsconfig.json"), include: ["probe.ts"], compilerOptions: { noEmit: true } }),
      );
      let output = "";
      try {
        execFileSync(join(ROOT, "node_modules/.bin/tsc"), ["-p", join(dir, "tsconfig.json")], { encoding: "utf8" });
      } catch (e) {
        output = String((e as { stdout?: string }).stdout ?? e);
      }
      expect(output).toMatch(/Cannot find name 'fetch'/);
      expect(output).toMatch(/Cannot find name 'document'/);
      expect(output).toMatch(/Cannot find name 'process'/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

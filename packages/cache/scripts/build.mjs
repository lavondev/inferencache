import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(pkgDir, "..", "..");
const srcDir = resolve(pkgDir, "src");
const distDir = resolve(pkgDir, "dist");

// 1. Keep prices.json in sync with @inferencache/engine.
copyFileSync(
  resolve(repoRoot, "packages/engine/src/pricing/prices.json"),
  resolve(srcDir, "prices.json"),
);

// 2. Keep package LICENSE in sync with repo root for npm tarball compliance (Apache-2.0).
copyFileSync(resolve(repoRoot, "LICENSE"), resolve(pkgDir, "LICENSE"));

// 3. Clean and compile TypeScript to plain ESM JavaScript in dist/.
rmSync(distDir, { recursive: true, force: true });
const tscBin = resolve(repoRoot, "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
execFileSync(tscBin, ["-p", resolve(pkgDir, "tsconfig.build.json")], {
  cwd: pkgDir,
  stdio: "inherit",
  shell: process.platform === "win32",
});

// 4. Bundle the React + Tailwind + Kokonut UI dashboard, then copy static runtime assets into dist/.
await import("./bundle-dashboard.mjs");
copyFileSync(resolve(srcDir, "dashboard.html"), resolve(distDir, "dashboard.html"));
copyFileSync(resolve(srcDir, "prices.json"), resolve(distDir, "prices.json"));
copyFileSync(resolve(srcDir, "gemini-prices.json"), resolve(distDir, "gemini-prices.json"));
cpSync(resolve(srcDir, "assets"), resolve(distDir, "assets"), { recursive: true });

// 5. Normalize dist/cli.js shebang to portable `#!/usr/bin/env node` (works on macOS, Linux, and Windows npm shims).
const cliPath = resolve(distDir, "cli.js");
const cliSource = readFileSync(cliPath, "utf8");
const normalizedCli = cliSource.replace(/^#![^\r\n]*/, "#!/usr/bin/env node");
writeFileSync(cliPath, normalizedCli, "utf8");
try {
  chmodSync(cliPath, 0o755);
} catch {
  // Ignore on filesystems that do not support POSIX chmod.
}

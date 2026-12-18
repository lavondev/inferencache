import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, optimize } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { build } from "vite";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const pkgDir = resolve(scriptDir, "..");
const repoRoot = resolve(pkgDir, "..", "..");
const dashboardDir = resolve(pkgDir, "dashboard");

// 1. Bundle React, three.js and Kokonut UI dashboard into a single zero-runtime-dep IIFE script.
const licenses = [
  "node_modules/react/LICENSE",
  "node_modules/react-dom/LICENSE",
  "node_modules/scheduler/LICENSE",
  "node_modules/lucide-react/LICENSE",
  "node_modules/motion/LICENSE.md",
  "node_modules/clsx/license",
  "node_modules/tailwind-merge/LICENSE.md",
  "node_modules/three/LICENSE",
].map((rel) => readFileSync(resolve(repoRoot, rel), "utf8").trim());

const result = await build({
  root: pkgDir,
  configFile: false,
  publicDir: false,
  envDir: false,
  logLevel: "warn",
  resolve: {
    alias: {
      "@": resolve(repoRoot, "src"),
    },
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  build: {
    target: "es2022",
    outDir: "src/assets",
    write: false,
    rolldownOptions: {
      input: resolve(dashboardDir, "main.tsx"),
      output: {
        format: "iife",
        entryFileNames: "dashboard.js",
      },
    },
  },
});

const [script, ...others] = result.output;
if (others.length || script?.type !== "chunk") {
  throw new Error("Expected a single dashboard script chunk");
}
const jsBanner = `/*! Generated from packages/cache/dashboard by scripts/bundle-dashboard.mjs.\n\n${licenses.join("\n\n---\n\n")}\n*/\n`;
writeFileSync(resolve(pkgDir, "src/assets/dashboard.js"), jsBanner + script.code);

// 2. Compile Tailwind v4 utilities + design tokens into static CSS (zero unsafe-inline needed).
const stylesPath = resolve(dashboardDir, "styles.css");
const stylesInput = readFileSync(stylesPath, "utf8");
const compiler = await compile(stylesInput, {
  base: dashboardDir,
  from: stylesPath,
  onDependency: () => {},
});

// Only the files that made it into the script, plus the page itself, so unused Kokonut components add no CSS.
const ownSources = script.moduleIds
  .map((id) => id.split("?")[0])
  .filter((id) => /\.tsx?$/.test(id) && !id.includes("node_modules"));
const scanner = new Scanner({
  sources: [...ownSources, resolve(pkgDir, "src/dashboard.html")].map((file) => ({
    base: dirname(file),
    pattern: basename(file),
    negated: false,
  })),
});
const candidates = scanner.scan();
const rawCss = compiler.build(candidates);
const optimized = optimize(rawCss, { file: "dashboard.css", minify: true });
const cssBanner = "/*! Generated from packages/cache/dashboard/styles.css by scripts/bundle-dashboard.mjs. */\n";
writeFileSync(resolve(pkgDir, "src/assets/dashboard.css"), cssBanner + optimized.code);

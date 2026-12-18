import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Network APIs the audit engine must never touch: the code behind "your file never leaves
// your browser" (ENGINE-ARCHITECTURE.md section 3). A test also replaces them with globals that
// throw and runs a full audit.
const NETWORK_GLOBALS = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "navigator", "importScripts", "sendBeacon"].map(
  (name) => ({ name, message: "The audit engine must not use the network." }),
);

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["packages/engine/src/**/*.ts"],
    rules: {
      "no-restricted-globals": ["error", ...NETWORK_GLOBALS],
      "no-restricted-properties": [
        "error",
        { object: "globalThis", property: "fetch", message: "The audit engine must not use the network." },
        { object: "self", property: "fetch", message: "The audit engine must not use the network." },
      ],
    },
  },
  {
    files: ["packages/cache/dashboard/**/*.tsx", "src/components/kokonutui/**/*.tsx"],
    rules: {
      // Kokonut UI registry primitives and dashboard adapters use imperative animation refs and reduced-motion effects.
      "react-hooks/refs": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/exhaustive-deps": "off",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Compiled npm package output & generated dashboard bundle.
    "packages/cache/dist/**",
    "packages/cache/src/assets/dashboard.js",
    "packages/cache/src/assets/dashboard.css",
    // Mutation testing output.
    ".stryker-tmp/**",
    "packages/engine/reports/**",
    // Private, git-excluded work (prospect lists, the lead finder) with its own tooling.
    "prospects/**",
    "frame-ingest-out/**",
    // Installed agent skills: third-party code and templates.
    ".agents/**",
    ".grok/**",
    "skills/**",
  ]),
]);

export default eslintConfig;

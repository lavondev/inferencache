import { defineConfig } from "vitest/config";

// Mutation testing runs the engine's tests once per mutant. The 1-million-row file and the
// compiler guard test neither cost/, checks/ nor combine/, so they're left out, and property
// tests run fewer cases.
export default defineConfig({
  test: {
    include: ["packages/engine/test/**/*.test.ts"],
    exclude: ["packages/engine/test/large-file.test.ts", "packages/engine/test/compile-guard.test.ts"],
    environment: "node",
    setupFiles: ["packages/engine/test/stryker-setup.ts"],
    testTimeout: 60_000,
  },
});

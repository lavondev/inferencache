import { defineConfig } from "vitest/config";

// The engine, the cache proxy and the benchmark harness are plain TypeScript with no framework imports, so their tests run in Node.
export default defineConfig({
  test: {
    include: ["packages/engine/test/**/*.test.ts", "packages/cache/test/**/*.test.ts", "packages/bench/test/**/*.test.ts", "src/**/*.test.ts"],
    environment: "node",
    testTimeout: 60_000,
  },
});

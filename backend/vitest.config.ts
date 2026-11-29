import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup/testEnv.ts"],
    hookTimeout: 30000,
    testTimeout: 30000,
    // Every test file truncates the same database, so files must run one at a time.
    fileParallelism: false,
  },
});

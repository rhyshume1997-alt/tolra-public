// Dedicated local run. Exclude deployment env files and keep these checks out of CI and the regular unit suite.
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  envDir: __dirname,
  resolve: { alias: { "@": path.resolve(__dirname, "../..") } },
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node", include: ["tests/rfq-local/acceptance.test.ts"],
    fileParallelism: false, testTimeout: 170_000, hookTimeout: 20_000,
  },
});

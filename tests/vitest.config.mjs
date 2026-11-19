// Run: npm test (uses vitest from the environment; see tests/README.md).
// No imports from "vitest" here or in the tests (globals: true), so the
// suite runs without vitest in this repo's own node_modules.
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export default {
  root,
  resolve: { alias: { "@": root } },
  test: {
    globals: true,
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/globalSetup.mjs"],
    setupFiles: ["tests/setupEnv.mjs"],
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    testTimeout: 30000,
    hookTimeout: 120000,
  },
};

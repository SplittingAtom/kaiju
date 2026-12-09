import { defineConfig } from "vitest/config";

// Files run one at a time (fileParallelism: false), and the suite relies on it. Vitest applies
// VITEST_MAX_WORKERS after fileParallelism, so a machine that sets it would run them side by side:
// drop it for this suite (KOBE-952; checked by packages/db/src/serial-suites.test.ts).
delete process.env.VITEST_MAX_WORKERS;

// Memory eval harness (KOBE-387, `e2e/memory-eval.sh`): measurements, not tests, so neither
// `pnpm test` nor `test:db` runs them. `relevance` needs KAIJU_TEST_DATABASE_URL (a throwaway
// database is created and dropped); `cache` talks to a running deployment (KAIJU_EVAL_URL).
export default defineConfig({
  test: {
    include: ["src/testing/memory-eval/**/*.eval.ts"],
    globalSetup: ["src/testing/db-global-setup.ts"],
    testTimeout: 600_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});

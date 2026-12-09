import { defineConfig } from "vitest/config";

// Files run one at a time (fileParallelism: false), and the suite relies on it. Vitest applies
// VITEST_MAX_WORKERS after fileParallelism, so a machine that sets it would run them side by side:
// drop it for this suite (KOBE-952; checked by packages/db/src/serial-suites.test.ts).
delete process.env.VITEST_MAX_WORKERS;

// Integration tests against a real Postgres 17: migrations, RLS catalog checks, cross-team probe.
// Requires KAIJU_TEST_DATABASE_URL (a superuser URL used only to create a throwaway database + roles).
export default defineConfig({
  test: {
    include: ["src/**/*.db.test.ts"],
    globalSetup: ["src/testing/global-setup.ts"],
    setupFiles: ["src/testing/db-setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});

import { defineConfig } from "vitest/config";

// Model gateway integration tests against a real Postgres 17 (principals, virtual keys).
// Requires KAIJU_TEST_DATABASE_URL (superuser URL used only for a throwaway database).
export default defineConfig({
  test: {
    include: ["src/**/*.db.test.ts"],
    globalSetup: ["src/testing/global-setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // VITEST_MAX_WORKERS (set on shared dev machines) overrides this and runs files side by side
    // in the one database: a file that measures site-wide state makes its own (KOBE-952).
    fileParallelism: false,
  },
});

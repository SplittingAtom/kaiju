import { defineConfig } from "vitest/config";

// Files run one at a time (fileParallelism: false), and the suite relies on it. Vitest applies
// VITEST_MAX_WORKERS after fileParallelism, so a machine that sets it would run them side by side:
// drop it for this suite (KOBE-952; checked by packages/db/src/serial-suites.test.ts).
delete process.env.VITEST_MAX_WORKERS;

// Backup → restore round trips against a real Postgres 17 and the real pg_dump/pg_restore/psql.
// Requires KAIJU_TEST_DATABASE_URL (superuser URL; throwaway databases and roles only) and
// PostgreSQL 17+ client binaries on PATH or in KAIJU_PG_BIN_DIR.
export default defineConfig({
  test: {
    include: ["src/**/*.db.test.ts"],
    globalSetup: ["src/testing/db-global-setup.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});

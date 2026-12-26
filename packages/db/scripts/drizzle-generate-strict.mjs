#!/usr/bin/env node
// `drizzle-kit generate`, failing when it cannot load the schema (KOBE-1135). drizzle-kit prints
// "Error: Cannot find module ..." and still exits 0 when an import of the schema is missing (for
// example @kaiju/protocol's dist/ before it is built), so db:check passed without comparing
// anything. Run from packages/db (pnpm --filter @kaiju/db run db:check).
import { spawnSync } from "node:child_process";

const run = spawnSync("drizzle-kit", ["generate"], { encoding: "utf8", shell: false });
process.stdout.write(run.stdout ?? "");
process.stderr.write(run.stderr ?? "");
if (run.error) {
  console.error(`db:check: could not run drizzle-kit: ${run.error.message}`);
  process.exit(1);
}
const failed = /^(Error|\w*Error):/m.test(`${run.stdout ?? ""}\n${run.stderr ?? ""}`);
if (run.status !== 0 || failed) {
  console.error(
    "db:check: drizzle-kit generate failed (build @kaiju/db's dependencies first: pnpm turbo run build --filter='@kaiju/db^...')",
  );
  process.exit(1);
}

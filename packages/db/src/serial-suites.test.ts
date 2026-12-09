import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * KOBE-952: a Vitest config with `fileParallelism: false` runs its files one at a time, and its
 * suites rely on that (the files share one database). Vitest 5 applies `VITEST_MAX_WORKERS` after
 * `fileParallelism` (and after a pinned `maxWorkers`), and turbo passes the variable through, so
 * on a machine that sets it the files ran side by side. Each such config drops the variable;
 * this resolves every tracked one with `VITEST_MAX_WORKERS=2` and expects one worker.
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** Resolves the config in its package (whose `vitest` it uses) and prints the worker count. */
const PROBE = `
import { createVitest } from "vitest/node";
const [root, config] = process.argv.slice(1);
const v = await createVitest({ root, config, watch: false, run: true, globalSetup: [] }, {}, {});
console.log(JSON.stringify({ maxWorkers: v.config.maxWorkers }));
await v.close();
`;

const serialConfigs = (): string[] =>
  execFileSync("git", ["ls-files", "*vitest*.config.*"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .filter((f) => /fileParallelism:\s*false/.test(readFileSync(join(ROOT, f), "utf8")));

const resolvedWorkers = (file: string): number => {
  const root = join(ROOT, dirname(file));
  const out = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", PROBE, root, join(ROOT, file)],
    { cwd: root, encoding: "utf8", env: { ...process.env, VITEST_MAX_WORKERS: "2" } },
  );
  const line = out.trim().split("\n").pop() ?? "";
  return (JSON.parse(line) as { maxWorkers: number }).maxWorkers;
};

describe("serial Vitest suites stay serial under VITEST_MAX_WORKERS (KOBE-952)", () => {
  const configs = serialConfigs();

  it("finds the serial suites", () => {
    expect(configs).toContain("packages/db/vitest.db.config.ts");
    expect(configs).toContain("services/model-gateway/vitest.db.config.ts");
  });

  it.each(configs)(
    "%s resolves to one worker with VITEST_MAX_WORKERS=2",
    (file) => {
      expect(resolvedWorkers(file)).toBe(1);
    },
    60_000,
  );
});

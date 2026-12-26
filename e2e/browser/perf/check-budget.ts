import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBudget, parseBaseline, toBaseline, type Overage } from "./budget.ts";
import { readBundleSizes } from "./bundles.ts";
import { preloadsWorkspace } from "./workspace-routes.ts";

/**
 * First-load JS budget in CI (KOBE-1080): after `next build`, fails when a route's gzipped
 * first-load JS is more than 5 % over `bundle-baseline.json`.
 *
 *   node e2e/browser/perf/check-budget.ts [--update] [<apps/web dir>]
 *
 * `--update` rewrites the baseline from the build (commit it with the change that grew the
 * bundle, and say why in the ticket's ledger).
 */
const TOLERANCE = 0.05;
const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../..");
const baselinePath = join(here, "bundle-baseline.json");
const args = process.argv.slice(2);
const update = args.includes("--update");
const appDir = args.find((a) => !a.startsWith("--")) ?? join(repo, "apps/web");

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;
const pct = (o: Overage) => `${(((o.bytes - o.baseline) / o.baseline) * 100).toFixed(1)} %`;

const sizes = readBundleSizes(appDir, preloadsWorkspace);
const shownPath = relative(process.cwd(), baselinePath) || baselinePath;

if (update) {
  writeFileSync(baselinePath, `${JSON.stringify(toBaseline(sizes), null, 2)}\n`);
  console.log(`bundle budget: wrote ${Object.keys(sizes).length} routes to ${shownPath}`);
  process.exit(0);
}

const result = checkBudget(
  parseBaseline(JSON.parse(readFileSync(baselinePath, "utf8")) as unknown),
  sizes,
  TOLERANCE,
);
for (const r of result.added)
  console.log(`bundle budget: new route ${r} (held to the largest recorded route)`);
for (const r of result.removed) console.log(`bundle budget: route ${r} is gone from the build`);
for (const o of result.shrunk)
  console.log(
    `bundle budget: ${o.route} shrank to ${kb(o.bytes)} gz (recorded ${kb(o.baseline)}); update the baseline to keep the gain`,
  );
for (const r of result.unmeasured)
  console.error(`bundle budget: ${r}: a first-load chunk is missing, size unknown`);
for (const o of result.over)
  console.error(
    `bundle budget: ${o.route} first-load JS ${kb(o.bytes)} gz is ${pct(o)} over the recorded ${kb(o.baseline)} (limit +${TOLERANCE * 100} %)`,
  );
if (!result.ok) {
  console.error(
    [
      "",
      "bundle budget: FAILED. Find what grew the shared bundle (a static import of a heavy module",
      "into a page or the root layout; load chat-only or rarely used pieces with React.lazy, which",
      "the budget does not count). If the growth is intended, record it:",
      "  pnpm --filter @kaiju/web build",
      "  node e2e/browser/perf/check-budget.ts --update",
      `and commit ${shownPath} with a line in the ticket's ledger saying why.`,
    ].join("\n"),
  );
  process.exit(1);
}
console.log(
  `bundle budget: ${Object.keys(sizes).length} routes within +${TOLERANCE * 100} % of ${shownPath}`,
);

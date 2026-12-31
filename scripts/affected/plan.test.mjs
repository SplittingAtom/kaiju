// Self-test of the affected-only plan (KOBE-927): node --test scripts/affected/plan.test.mjs
// Fixture graph: which changes seed which packages, the always-run guards, the full fallbacks,
// cross-folder reads. Real repository: every workspace package is known to the plan, protocol
// and db changes reach their dependants and CI's db jobs, verify keeps every guard, and ci.yml
// runs the full suite in the merge queue and on main.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ALWAYS_TEST,
  DB_GUARD_FILES,
  findReaders,
  isDocLike,
  ownerOf,
  plan,
  referencePattern,
  stripComments,
} from "./lib.mjs";
import { packageSources, withDependants, workspacePackages } from "./plan.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

// --- fixture graph -------------------------------------------------------------------------

const PACKAGES = [
  { name: "@kaiju/protocol", dir: "packages/protocol", scripts: ["test"] },
  { name: "@kaiju/db", dir: "packages/db", scripts: ["test", "test:db"] },
  { name: "@kaiju/server", dir: "services/server", scripts: ["test", "test:db"] },
  { name: "@kaiju/web", dir: "apps/web", scripts: ["test"] },
  { name: "@kaiju/chart", dir: "charts/kaiju", scripts: ["test"] },
  { name: "@kaiju/license-check", dir: "tools/license-check", scripts: ["test"] },
];
// package -> its workspace dependencies
const DEPS = {
  "@kaiju/protocol": [],
  "@kaiju/db": ["@kaiju/protocol"],
  "@kaiju/server": ["@kaiju/db", "@kaiju/protocol"],
  "@kaiju/web": ["@kaiju/protocol"],
  "@kaiju/chart": ["@kaiju/server"],
  "@kaiju/license-check": [],
};
function fakeDependants(seeds) {
  const out = new Set(seeds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pkg, deps] of Object.entries(DEPS)) {
      if (!out.has(pkg) && deps.some((d) => out.has(d))) {
        out.add(pkg);
        grew = true;
      }
    }
  }
  return [...out];
}
const SOURCES = [
  // the server's tests read the chart's values and docs/install.md
  { pkg: "@kaiju/server", text: 'readFileSync(join(ROOT, "charts/kaiju/values.yaml"))' },
  {
    pkg: "@kaiju/server",
    text: 'const doc = new URL("../../../docs/install.md", import.meta.url)',
  },
  // web reads every ledger
  { pkg: "@kaiju/web", text: 'const LEDGER_DIR = new URL("docs/ledger/", REPO);' },
  // a container path and prose, not reads
  { pkg: "@kaiju/chart", text: "mountPath: /app/apps/web/.next/cache" },
  { pkg: "@kaiju/license-check", text: "deployables: [web]" },
];
const run = (changed, extra = {}) =>
  plan({
    changed,
    packages: PACKAGES,
    sources: () => SOURCES,
    withDependants: fakeDependants,
    ...extra,
  });

test("a web-only change runs web, the guards in @kaiju/db, and no db job", () => {
  const p = run(["apps/web/lib/x.ts"]);
  assert.equal(p.full, false);
  assert.deepEqual(p.packages, ["@kaiju/web"]);
  assert.deepEqual(p.test, ["@kaiju/db", "@kaiju/web"]);
  assert.deepEqual(p.testDb, []);
  assert.equal(p.db, false);
  assert.equal(p.web, true);
  assert.equal(p.server, false);
});

test("a protocol change triggers server, db and web, and CI's db jobs", () => {
  const p = run(["packages/protocol/src/index.ts"]);
  for (const name of [
    "@kaiju/protocol",
    "@kaiju/db",
    "@kaiju/server",
    "@kaiju/web",
    "@kaiju/chart",
  ]) {
    assert.ok(p.packages.includes(name), name);
  }
  assert.equal(p.db, true);
  assert.equal(p.web, true);
  assert.equal(p.server, true);
  assert.deepEqual(p.testDb, ["@kaiju/db", "@kaiju/server"]);
});

test("a db change triggers the server and CI's db jobs, not web", () => {
  const p = run(["packages/db/drizzle/0300_x.sql"]);
  assert.deepEqual(p.packages, ["@kaiju/chart", "@kaiju/db", "@kaiju/server"]);
  assert.equal(p.db, true);
  assert.equal(p.web, false);
});

test("the repo-wide guards and the probe suite run on every plan, even an empty one", () => {
  assert.deepEqual(ALWAYS_TEST, ["@kaiju/db"]);
  for (const changed of [[], ["apps/web/a.tsx"], ["docs/ledger/KOBE-9.md"]]) {
    const p = run(changed);
    for (const name of ALWAYS_TEST) assert.ok(p.test.includes(name), `${changed}: test ${name}`);
  }
  // the catalog check, probe suite and team-deleting guards exist where verify runs them from
  for (const file of [
    "src/catalog.db.test.ts",
    "src/probe.db.test.ts",
    "src/team-deleting-guards.db.test.ts",
  ]) {
    assert.ok(DB_GUARD_FILES.includes(file), file);
    assert.ok(existsSync(join(ROOT, "packages/db", file)), `${file} moved: update DB_GUARD_FILES`);
  }
  const verify = readFileSync(join(ROOT, "scripts/verify.sh"), "utf8");
  assert.match(verify, /DB_GUARD_FILES/);
});

test("a file outside every package and docs runs the full suite", () => {
  for (const file of [
    "pnpm-lock.yaml",
    "turbo.json",
    "package.json",
    ".github/workflows/ci.yml",
    "scripts/ci-postgres.sh",
    "images/sandbox/Dockerfile",
    "e2e/gate2/sandbox.sh",
    "a-new-top-level-dir/x.ts",
  ]) {
    const p = run(["apps/web/a.ts", file]);
    assert.equal(p.full, true, file);
    assert.equal(p.db, true, file);
    assert.deepEqual(p.packages, PACKAGES.map((x) => x.name).sort(), file);
    assert.match(p.reasons[0], new RegExp(file.replace(/[.]/g, "\\.")));
  }
});

test("a forced full plan (merge queue, main) runs every package and the db jobs", () => {
  const p = run(["apps/web/a.ts"], { fullReason: "merge_group" });
  assert.equal(p.full, true);
  assert.deepEqual(p.reasons, ["merge_group"]);
  assert.deepEqual(p.testDb, ["@kaiju/db", "@kaiju/server"]);
  assert.equal(p.db && p.web && p.server, true);
});

test("a ledger change seeds only the packages that read it; every other doc runs full", () => {
  assert.deepEqual(run(["docs/ledger/KOBE-1.md"]).packages, ["@kaiju/web"]);
  assert.deepEqual(run(["docs/ledger/TEMPLATE.md"]).packages, ["@kaiju/web"]);
  // tests build docs/ paths from variables (join(root, dir)) a text match cannot see: fail closed
  for (const file of [
    "docs/specs/new.md",
    "docs/install.md",
    "docs/guide/chat.md",
    "docs/RUN-LEDGER.md",
    "README.md",
    "CLAUDE.md",
  ]) {
    assert.equal(run([file]).full, true, file);
  }
  assert.ok(
    isDocLike("docs/ledger/a.md") && !isDocLike("docs/guide/a.md") && !isDocLike("README.md"),
  );
});

test("a package that reads another package's folder is seeded when it changes", () => {
  const p = run(["charts/kaiju/values.yaml"]);
  assert.ok(p.packages.includes("@kaiju/server"));
  assert.equal(p.db, true);
  // the chart's container path "/app/apps/web" is not a read of apps/web
  assert.deepEqual(run(["apps/web/x.ts"]).packages, ["@kaiju/web"]);
});

test("ownerOf picks the package folder, never a prefix of another name", () => {
  const pkgs = [...PACKAGES, { name: "x", dir: "packages/db-extra", scripts: [] }];
  assert.equal(ownerOf("packages/db/src/a.ts", pkgs)?.name, "@kaiju/db");
  assert.equal(ownerOf("packages/db-extra/a.ts", pkgs)?.name, "x");
  assert.equal(ownerOf("packages/dbx", pkgs), undefined);
});

test("reference patterns: the forms paths are built in, and what is not a read", () => {
  const dir = (p) => referencePattern(p, { kind: "dir" });
  const file = (p) => referencePattern(p, { kind: "file" });
  const prefix = (p) => referencePattern(p, { kind: "prefix" });
  assert.match(
    'import("../../../packages/session-token/src/index.js")',
    prefix("packages/session-token"),
  );
  assert.match('join(ROOT, "charts", "kaiju", "values.yaml")', prefix("charts/kaiju"));
  assert.doesNotMatch("mountPath: /app/apps/web/.next/cache", prefix("apps/web"));
  assert.match('join(ROOT, "docs", "install.md")', file("docs/install.md"));
  assert.match("`${ROOT}/docs/install.md`", file("docs/install.md"));
  assert.match('readdirSync(join(REPO_ROOT, "docs"))', dir("docs"));
  assert.match('new URL("../../../docs/", import.meta.url)', dir("docs"));
  assert.match("`${repoRoot}/docs/${name}`", dir("docs"));
  assert.match('join(here, "..", "..", "docs")', dir("docs"));
  // "docs" as a word, a volume's own folder, or the first segment of docs/guide is not docs/
  assert.doesNotMatch('repository: "docs"', dir("docs"));
  assert.doesNotMatch('path.join(root, "docs")', dir("docs"));
  assert.doesNotMatch('join(PKG, "..", "..", "docs", "guide")', dir("docs"));
  assert.match('join(PKG, "..", "..", "docs", "guide")', dir("docs/guide"));
  assert.doesNotMatch('"skills/x/README.md"', file("README.md"));
  assert.match('readFileSync(join(ROOT, "README.md"))', file("README.md"));
});

test("whole-line comments are not reads; code is", () => {
  const text = stripComments(
    "// see charts/kaiju/values.yaml\n * apps/web/x\nread('charts/kaiju/a')",
  );
  assert.deepEqual(
    [...findReaders([{ path: "charts/kaiju", kind: "prefix" }], [{ pkg: "a", text }])],
    ["a"],
  );
  assert.deepEqual(
    [...findReaders([{ path: "apps/web", kind: "prefix" }], [{ pkg: "a", text }])],
    [],
  );
});

// --- the real repository -------------------------------------------------------------------

const realPackages = workspacePackages();
let realSourcesCache;
const realPlan = (changed) =>
  plan({
    changed,
    packages: realPackages,
    sources: () => (realSourcesCache ??= packageSources(realPackages)),
    withDependants: (seeds) => withDependants(seeds),
  });

test("every workspace package folder is known to the plan (a new package cannot be skipped)", () => {
  const globs = readFileSync(join(ROOT, "pnpm-workspace.yaml"), "utf8")
    .split("\n")
    .map((l) => /^\s+-\s+"?([\w.-]+)\/\*"?\s*$/.exec(l)?.[1])
    .filter(Boolean);
  assert.ok(globs.length >= 5, `workspace globs: ${globs}`);
  const dirs = globs.flatMap((g) =>
    readdirSync(join(ROOT, g), { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(ROOT, g, d.name, "package.json")))
      .map((d) => `${g}/${d.name}`),
  );
  const known = new Set(realPackages.map((p) => p.dir));
  for (const dir of dirs) {
    assert.ok(known.has(dir), `${dir} is a workspace package the plan does not know`);
    assert.ok(realPlan([`${dir}/x.ts`]).packages.length > 0, `${dir}: a change seeds nothing`);
  }
});

test("real graph: protocol and db changes trigger server, db and web jobs", () => {
  const protocol = realPlan(["packages/protocol/src/index.ts"]);
  for (const name of ["@kaiju/db", "@kaiju/server", "@kaiju/web", "@kaiju/sandbox-agent"]) {
    assert.ok(protocol.packages.includes(name), `protocol -> ${name}`);
  }
  assert.equal(protocol.db && protocol.web && protocol.server, true);
  const db = realPlan(["packages/db/src/schema/index.ts"]);
  assert.ok(db.packages.includes("@kaiju/server"));
  assert.ok(db.testDb.includes("@kaiju/server") && db.testDb.includes("@kaiju/db"));
  assert.equal(db.db, true);
  assert.equal(realPlan(["apps/web/lib/x.ts"]).db, false);
});

test("real graph: the chart's values reach the server's tests (cross-folder read)", () => {
  const p = realPlan(["charts/kaiju/values.yaml"]);
  assert.ok(p.packages.includes("@kaiju/server"));
  assert.equal(p.db, true);
});

test("pnpm verify keeps every repo-wide guard; verify:full keeps the old chain", () => {
  const verify = readFileSync(join(ROOT, "scripts/verify.sh"), "utf8");
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.scripts.verify, "scripts/verify.sh");
  for (const guard of [
    "scripts/check-test-db-env.sh",
    "scripts/check-public-hygiene.sh",
    "scripts/check-site-wording.mjs",
    "node scripts/rename/guard.mjs",
    "scripts/rename/rename.test.mjs",
    "scripts/affected/plan.test.mjs",
    "scripts/web-routes.test.mjs",
    "pnpm license:check",
    "$KAIJU_PLAN_TEST",
    "$KAIJU_PLAN_TEST_DB",
    "$KAIJU_PLAN_DB_GUARD_FILES",
    "exec pnpm run verify:full",
  ]) {
    assert.ok(verify.includes(guard), `verify.sh lost ${guard}`);
    if (!guard.startsWith("$") && !guard.startsWith("exec")) {
      assert.ok(
        pkg.scripts["verify:full"].includes(guard.replace(/^node /, "")),
        `verify:full lost ${guard}`,
      );
    }
  }
  for (const step of ["pnpm format", "pnpm lint", "pnpm typecheck", "pnpm test", "pnpm test:db"]) {
    assert.ok(pkg.scripts["verify:full"].includes(step), `verify:full lost ${step}`);
  }
  // KOBE-823: the guards in @kaiju/db#test are never replayed from Turbo's cache.
  const turbo = JSON.parse(readFileSync(join(ROOT, "turbo.json"), "utf8"));
  assert.equal(turbo.tasks["@kaiju/db#test"].cache, false);
});

test("ci.yml: full suite in the merge queue and on main; db jobs and web shards follow the plan", () => {
  const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  assert.match(ci, /^\s+merge_group:/m);
  // the plan is forced full for every event but a push to a branch other than main
  assert.match(ci, /github\.event_name != 'push' \|\| github\.ref == 'refs\/heads\/main'/);
  assert.match(ci, /--full/);
  const job = (name) => {
    const m = new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [\\w-]+:\\n|(?![\\s\\S]))`, "m").exec(ci);
    assert.ok(m, `job ${name}`);
    return m[1];
  };
  // static (format, build, typecheck, lint, licence, repo guards, this test) never waits on the plan
  const staticJob = job("static");
  assert.doesNotMatch(staticJob, /^\s{4}if:/m);
  for (const step of [
    "check-public-hygiene.sh",
    "check-site-wording.mjs",
    "rename/guard.mjs",
    "plan.test.mjs",
  ]) {
    assert.ok(staticJob.includes(step), `static lost ${step}`);
  }
  // KOBE-1088: static also lints and tests the chart on Helm 4, after every step that needs Helm 3
  assert.ok(
    staticJob.indexOf("Install Helm 4") > staticJob.indexOf("pnpm license:check"),
    "Helm 4 comes last in static",
  );
  assert.match(staticJob, /sha256sum -c -/);
  assert.match(staticJob, /helm version --short \| grep -q '\^v4\\\.'/);
  assert.match(
    staticJob,
    /Chart lint and render tests on Helm 4[\s\S]*@kaiju\/chart lint && pnpm --filter @kaiju\/chart test/,
  );
  // a sharded job's matrix covers every N of its --shard=N/total
  for (const [name, total] of [
    ["unit-web", 2],
    ["db-server", 3],
  ]) {
    const shards = Array.from({ length: total }, (_, i) => i + 1).join(", ");
    assert.ok(job(name).includes(`shard: [${shards}]`), `${name} matrix`);
    assert.ok(job(name).includes(`--shard="\${SHARD}/${total}"`), `${name} --shard`);
  }
  // unit always runs and always tests @kaiju/db (the plan's test list includes it)
  assert.doesNotMatch(job("unit"), /^\s{4}if:/m);
  assert.match(job("unit"), /needs\.plan\.outputs\.test/);
  for (const name of ["db-core", "db-server"]) {
    assert.match(job(name), /if: \$\{\{ needs\.plan\.outputs\.db == 'true' \}\}/, name);
  }
  assert.match(job("unit-web"), /if: \$\{\{ needs\.plan\.outputs\.web == 'true' \}\}/);
  // the required checks run always() and accept a skip only when the plan said so
  for (const name of ["checks", "db"]) {
    assert.match(job(name), /if: \$\{\{ always\(\) \}\}/, name);
    assert.match(job(name), /PLAN: \$\{\{ needs\.plan\.result \}\}/, name);
  }
  assert.match(job("checks"), /needs: \[plan, static, unit, unit-web\]/);
  assert.match(job("db"), /needs: \[plan, db-core, db-server\]/);
});

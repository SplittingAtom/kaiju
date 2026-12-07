// Which workspace packages a change can affect (KOBE-927). Pure functions; plan.mjs feeds them
// the real repository (git, turbo) and the tests feed them fixtures.
//
// Rules, conservative on purpose (when in doubt, run it):
// - a changed file inside a workspace package seeds that package; Turbo adds its dependants;
// - a changed file outside every package seeds a full run, except ticket ledgers (docs/ledger/**),
//   which seed the packages whose sources name them (or a folder holding them). Other docs run
//   full: tests read docs/ from paths built out of variables a text match cannot see;
// - a package whose sources name another package's folder (tests reading charts/kaiju/values.yaml,
//   docs/install.md, ../../../packages/session-token/...) is seeded when that package changes:
//   Turbo only knows imports, not files read across folders;
// - ALWAYS_TEST runs on every plan: @kaiju/db's unit tests are the repo-wide guards (team
//   setters, run_usage retention, audit events; KOBE-823 keeps them uncached). DB_GUARD_FILES (RLS
//   catalog check, cross-team probe suite, team-deleting guards; ~12 s) run on every local plan
//   with a database; all of @kaiju/db's test:db (~8 min) only when @kaiju/db is affected.

/** Packages whose `test` runs on every plan: the repo-wide guards scan the whole tree (KOBE-823). */
export const ALWAYS_TEST = Object.freeze(["@kaiju/db"]);
/** @kaiju/db's Postgres suites that run on every local plan (paths from packages/db). */
export const DB_GUARD_FILES = Object.freeze([
  "src/catalog.db.test.ts",
  "src/probe.db.test.ts",
  "src/team-deleting-guards.db.test.ts",
]);

/**
 * Ticket ledgers: changes here seed only the packages that name the file or a folder holding it.
 * Every other file outside the packages (all other docs included) fails closed: full suite.
 */
export function isDocLike(file) {
  return file.startsWith("docs/ledger/");
}

/** The package whose folder holds `file` (longest folder wins), or undefined. */
export function ownerOf(file, packages) {
  let best;
  for (const pkg of packages) {
    if (file.startsWith(`${pkg.dir}/`) && (!best || pkg.dir.length > best.dir.length)) best = pkg;
  }
  return best;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A path starts at a boundary: not inside a longer word or path ("/app/apps/web" is a container
// path, not apps/web), but after "../" or a template's "}/" (`${ROOT}/docs/install.md`).
const BEFORE = String.raw`(?:^|(?<=[^A-Za-z0-9_.\-/])|(?<=\.\./)|(?<=\}/))`;
// Segments joined by "/" or written as separate arguments: join(ROOT, "docs", "install.md").
const TOP_BEFORE = String.raw`(?:(?<=\.\./)|(?<=\$\{\w*(?:ROOT|REPO|repo|\w+_ROOT)\w*\}/)|(?<=(?:ROOT|REPO|repo|\w+_ROOT)\w*\s*,\s*["'\`])|(?<=\.\.["'\`]\s*,\s*["'\`]))`;
const SEP = String.raw`(?:/|["'\`]\s*,\s*["'\`])`;

/**
 * A pattern that finds a reference to `path`. `prefix`: anything below the path counts too (a
 * package folder). Otherwise a folder counts only as itself ("docs/guide", join(ROOT, "docs"),
 * `${ROOT}/docs/${name}`), so naming one file under docs/ does not make a package read all docs.
 */
export function referencePattern(path, { kind }) {
  const body = path.split("/").map(escape).join(SEP);
  // A bare top-level name ("docs", "README.md") is a common word in code; count it only where a
  // path from the repository root is built: "../docs", `${ROOT}/docs`, join(ROOT, "docs"),
  // join(here, "..", "docs").
  const before = path.includes("/") ? BEFORE : TOP_BEFORE;
  if (kind === "prefix" || kind === "file") return new RegExp(before + body, "m");
  // The folder ends here: a closing quote not followed by a further literal segment (join(ROOT,
  // "docs", "guide") names docs/guide, not docs), `${...}` or "/" plus a quote.
  const after = String.raw`(?=["'\`](?!\s*,\s*["'\`])|/\$\{|/["'\`]|$)`;
  return new RegExp(before + body + after, "m");
}

/** Drops whole-line comments, so a path named only in prose is not a read. */
export function stripComments(text) {
  return text
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\/\*|\*|#|<!--)/.test(line))
    .join("\n");
}

/** Targets a changed file asks readers for: a package folder, or a doc file and its folders. */
export function targetsFor(file, owner) {
  if (owner) return [{ path: owner.dir, kind: "prefix" }];
  const parts = file.split("/");
  const targets = [{ path: file, kind: "file" }];
  for (let i = parts.length - 1; i >= 1; i--) {
    targets.push({ path: parts.slice(0, i).join("/"), kind: "dir" });
  }
  return targets;
}

/**
 * Packages (other than the target's own) whose sources match any target.
 * @param {{path: string, kind: string, owner?: string}[]} targets
 * @param {{pkg: string, text: string}[]} sources comment-stripped source texts
 */
export function findReaders(targets, sources) {
  const unique = new Map(targets.map((t) => [`${t.kind}:${t.path}`, t]));
  const patterns = [...unique.values()].map((t) => ({
    owner: t.owner,
    re: referencePattern(t.path, t),
  }));
  const readers = new Set();
  for (const { pkg, text } of sources) {
    if (readers.has(pkg)) continue;
    if (patterns.some(({ owner, re }) => owner !== pkg && re.test(text))) readers.add(pkg);
  }
  return readers;
}

/**
 * The plan for a set of changed files.
 * @param {object} input
 * @param {string[]} input.changed repo-relative paths (added, modified, deleted, untracked)
 * @param {{name: string, dir: string, scripts: string[]}[]} input.packages every workspace package
 * @param {() => {pkg: string, text: string}[]} input.sources package sources, read on demand
 * @param {(seeds: string[]) => string[]} input.withDependants seeds plus their dependants (Turbo)
 * @param {string} [input.fullReason] forces the full suite (merge queue, main, no base)
 */
export function plan({ changed, packages, sources, withDependants, fullReason }) {
  const all = packages.map((p) => p.name).sort();
  const hasTestDb = new Set(
    packages.filter((p) => p.scripts.includes("test:db")).map((p) => p.name),
  );
  const full = (reasons) => ({
    full: true,
    reasons,
    packages: all,
    test: all,
    testDb: all.filter((n) => hasTestDb.has(n)),
    db: true,
    ...flags(all),
  });
  if (fullReason) return full([fullReason]);

  const outside = [];
  const owned = new Set();
  const targets = [];
  for (const file of changed) {
    const owner = ownerOf(file, packages);
    if (owner) owned.add(owner.name);
    else if (!isDocLike(file)) outside.push(file);
    for (const t of targetsFor(file, owner)) targets.push({ ...t, owner: owner?.name });
  }
  if (outside.length > 0) {
    const shown = outside.slice(0, 5).join(", ") + (outside.length > 5 ? ", ..." : "");
    return full([`changed outside every package and docs/ledger: ${shown}`]);
  }

  const readers = targets.length > 0 ? findReaders(targets, sources()) : new Set();
  const seeds = [...new Set([...owned, ...readers])].sort();
  const affected = seeds.length > 0 ? [...new Set(withDependants(seeds))].sort() : [];
  const affectedDb = affected.filter((n) => hasTestDb.has(n));
  return {
    full: false,
    reasons: [
      `changed packages: ${[...owned].sort().join(" ") || "none"}`,
      `packages that read changed files: ${
        [...readers]
          .filter((r) => !owned.has(r))
          .sort()
          .join(" ") || "none"
      }`,
    ],
    packages: affected,
    test: [...new Set([...affected, ...ALWAYS_TEST])].sort(),
    testDb: affectedDb,
    // CI's db jobs: only when a package with Postgres suites is affected (the merge queue and
    // main always run them).
    db: affectedDb.length > 0,
    ...flags(affected),
  };
}

function flags(names) {
  return {
    web: names.includes("@kaiju/web"),
    server: names.includes("@kaiju/server"),
    sandboxAgent: names.includes("@kaiju/sandbox-agent"),
  };
}

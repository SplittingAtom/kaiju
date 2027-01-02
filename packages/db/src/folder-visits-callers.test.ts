import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Who may name `folder_visits` (KOBE-1207). When a member opened a shared folder is theirs alone, so
 * one server module holds every query of the table, each naming the acting member, and only the
 * member's own routes use that module. This scans every tracked source, script and migration (tests
 * excluded, like `team-setters.test.ts`) and fails when any other file names the table, also in a
 * name built from parts, or uses the module.
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const ALLOWED: Readonly<Record<string, string>> = {
  "services/server/src/projects/folder-visits.ts": "every query of it, always the acting member's",
  "packages/db/src/schema/folder-visits.ts": "the table",
  "packages/db/src/tenancy/workspace.ts": "the list of team tables",
  "packages/db/src/deletion-plan.ts": "goes with the membership",
  "packages/db/drizzle/0355_folder_visits.sql": "creates it",
  "packages/db/drizzle/0356_folder_visits_rls.sql": "its row security",
};

/** Who imports a `folder-visits` module: the schema's, and the server's with the queries. */
const ALLOWED_IMPORTS: Readonly<Record<string, string>> = {
  "packages/db/src/schema/index.ts": "the schema",
  "services/server/src/routes/projects/changes.ts": "the member's marks and opening",
  "services/server/src/routes/projects/core.ts": "the counts in the member's folder list",
};

const SOURCE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|sql|sh|bash|py)$/;
const TEST_CODE = /(?:\.test\.[a-z]+$|(?:^|\/)(?:testing|test-support|__tests__)\/)/;
/** The name (`folder_visits`, `folderVisits`), or a built-up form of it. */
const MENTION = [
  /folder_?visit(?!_minutes)/i,
  // "folder" + "Visits", ["folder", "visits"].join("_"), 'folder_' || 'visits', `folder_${"visits"}`
  /folder_?["'`}][\s\S]{0,60}?visits/i,
  /folder_(?:["'`]|\$\{)/i,
  /(?:["'`]|\})_visits/i,
];
const IMPORT = /["'`][^"'`\n]*\bfolder-visits(?:\.js)?["'`]/;

function withoutComments(file: string, source: string): string {
  if (file.endsWith(".sql")) return source.replace(/--[^\n]*/g, "");
  if (/\.(?:sh|bash|py)$/.test(file)) return source.replace(/^\s*#[^\n]*/gm, "");
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

const mentions = (file: string, source: string): boolean =>
  MENTION.some((p) => p.test(withoutComments(file, source)));
const imports = (file: string, source: string): boolean =>
  IMPORT.test(withoutComments(file, source));

const sources = (): string[] =>
  execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter((f) => SOURCE.test(f) && !TEST_CODE.test(f) && !f.includes("node_modules/"));

function check(
  files: readonly string[],
  found: (file: string, source: string) => boolean,
  allowed: Readonly<Record<string, string>>,
) {
  const named = files.filter((f) => found(f, readFileSync(`${ROOT}${f}`, "utf8")));
  expect(named.filter((f) => !Object.hasOwn(allowed, f))).toEqual([]);
  // A stale entry hides nothing today but would let a later change through unseen.
  expect(Object.keys(allowed).filter((f) => !named.includes(f))).toEqual([]);
}

describe("who reads folder visits (KOBE-1207)", () => {
  it("recognises the name and built-up forms, not comments or other words", () => {
    for (const source of [
      "sql`SELECT opened_at FROM folder_visits`",
      "tx.select().from(folderVisits)",
      "schema.folderVisits",
      `const t = ["folder", "visits"].join("_");`,
      `schema["folder" + "Visits"]`,
      `const t = "folder_" + "visits";`,
      'const t = `folder_${"visits"}`;',
      'const t = `${"folder"}_visits`;',
      `const t = name + "_visits";`,
    ]) {
      expect(mentions("x.ts", source), source).toBe(true);
    }
    expect(mentions("x.sql", "EXECUTE 'SELECT * FROM folder_' || 'visits';")).toBe(true);
    expect(mentions("x.sh", `psql -c "SELECT * FROM folder_visits"`)).toBe(true);
    expect(mentions("x.ts", "// folder_visits\n/* folderVisits */")).toBe(false);
    expect(mentions("x.sql", "-- folder_visits")).toBe(false);
    expect(mentions("x.ts", `project.kind === "folder" || visible`)).toBe(false);
    expect(imports("x.ts", `import { openFolder } from "../projects/folder-visits.js";`)).toBe(
      true,
    );
  });

  it("only the allowlisted files name the table", () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(500);
    check(files, mentions, ALLOWED);
  });

  it("only the member's own routes use its queries", () => {
    check(sources(), imports, ALLOWED_IMPORTS);
  });
});

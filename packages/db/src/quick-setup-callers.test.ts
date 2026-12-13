import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TEAM_TABLES, USER_TABLES } from "./tenancy.js";

/**
 * Skills QuickSetup (KOBE-993; CLAUDE.md non-negotiables, user-approved 2026-12-12): a Site admin
 * reaches a Workspace they are not a member of only through `withQuickSetupTeam()`, only from the
 * files listed here, and those files name only the Workspace tables of skill metadata and installs
 * (never conversations, files, memory or other team data). Scans every tracked source; test code
 * is not scanned.
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The only files that may call (or otherwise name) `withQuickSetupTeam`, with why. */
const ALLOWED_CALLERS: Readonly<Record<string, string>> = {
  "packages/db/src/quick-setup.ts": "the definition",
  "services/server/src/skills/quick-setup/columns.ts": "the grid's Workspace column (reads)",
  "services/server/src/skills/quick-setup/evaluate.ts": "a staged change's Workspace source",
  "services/server/src/skills/quick-setup/apply.ts": "Save: each change touching a Workspace",
};

/** The QuickSetup server module: every file in it is held to the table rule below. */
const MODULE = "services/server/src/skills/quick-setup/";

/** Workspace tables QuickSetup may name: skill metadata and installs, their versions and reviews. */
const ALLOWED_TEAM_TABLES = new Set([
  "team_skills",
  "team_skill_versions",
  "team_skill_reviews",
  "team_skill_installs",
]);

const SOURCE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|sql|sh|bash|py)$/;
const TEST_CODE = /(?:\.test\.[a-z]+$|(?:^|\/)(?:testing|test-support|__tests__)\/)/;
const PLAIN_IMPORT = /\b(?:import|export)\s+(?:type\s+)?\{[^}]*\}\s*from\s*["'][^"']+["'];?/g;
const CALLS = /\bwithQuickSetupTeam\b/;

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

/** Whether `source` names withQuickSetupTeam beyond a plain (un-renamed) import or re-export. */
function callsQuickSetup(source: string): boolean {
  const rest = withoutComments(source).replace(PLAIN_IMPORT, (s) => (/\bas\b/.test(s) ? s : ""));
  return CALLS.test(rest);
}

/** The team and user tables `source` names in SQL (after FROM, JOIN, INTO, UPDATE, TABLE). */
function tablesNamed(source: string): string[] {
  const code = withoutComments(source);
  return [...TEAM_TABLES, ...USER_TABLES].filter((t) =>
    new RegExp(`\\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\\s+(?:public\\.)?"?${t}\\b`, "i").test(code),
  );
}

function trackedSources(): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  return out
    .split("\0")
    .filter((f) => SOURCE.test(f) && !TEST_CODE.test(f) && !f.includes("node_modules/"));
}

describe("QuickSetup's Workspace access (KOBE-993)", () => {
  it("recognises calls, and not plain imports or comments", () => {
    expect(callsQuickSetup("await withQuickSetupTeam(db, id, 'x', fn)")).toBe(true);
    expect(callsQuickSetup(`import { withQuickSetupTeam as w } from "@kaiju/db";`)).toBe(true);
    expect(callsQuickSetup(`import { withQuickSetupTeam } from "@kaiju/db";`)).toBe(false);
    expect(callsQuickSetup(`export { withQuickSetupTeam } from "./quick-setup.js";`)).toBe(false);
    expect(callsQuickSetup("// withQuickSetupTeam\n/* withQuickSetupTeam */")).toBe(false);
    expect(tablesNamed("SELECT * FROM threads JOIN team_skills")).toContain("threads");
    expect(tablesNamed("SELECT * FROM team_skill_installs")).toEqual(["team_skill_installs"]);
    expect(tablesNamed("UPDATE public.semantic_memory_items SET x = 1")).toContain(
      "semantic_memory_items",
    );
    expect(tablesNamed("const files = new Map(); for (const threads of x) {}")).toEqual([]);
  });

  it("only the listed files call withQuickSetupTeam", () => {
    const files = trackedSources();
    expect(files.length).toBeGreaterThan(500);
    const callers = files.filter((f) => callsQuickSetup(readFileSync(`${ROOT}${f}`, "utf8")));
    expect(
      callers.filter((f) => !Object.hasOwn(ALLOWED_CALLERS, f)),
      "a new QuickSetup caller: get it reviewed and listed here (CLAUDE.md, KOBE-993)",
    ).toEqual([]);
    expect(Object.keys(ALLOWED_CALLERS).filter((f) => !callers.includes(f))).toEqual([]);
  });

  it("the QuickSetup module names no Workspace table beyond skill metadata and installs", () => {
    const files = trackedSources().filter(
      (f) => f.startsWith(MODULE) || Object.hasOwn(ALLOWED_CALLERS, f),
    );
    expect(files.length).toBeGreaterThanOrEqual(Object.keys(ALLOWED_CALLERS).length);
    const outside = files.flatMap((f) =>
      tablesNamed(readFileSync(`${ROOT}${f}`, "utf8"))
        .filter((t) => !ALLOWED_TEAM_TABLES.has(t))
        .map((t) => `${f}: ${t}`),
    );
    expect(outside, "QuickSetup reads only skill metadata and installs").toEqual([]);
  });

  it("CLAUDE.md lists the exception and this guard", () => {
    const claude = readFileSync(`${ROOT}CLAUDE.md`, "utf8");
    expect(claude).toContain("(KOBE-993, user-approved 2026-12-12)");
    expect(claude).toContain("`packages/db/src/quick-setup.ts`");
    expect(claude).toContain("`packages/db/src/quick-setup-callers.test.ts`");
  });
});

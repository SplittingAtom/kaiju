import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Connector skill opt-out summary (KOBE-1020/1027; CLAUDE.md non-negotiables, user-approved
 * 2026-12-20): the site-wide `connector_skill_optout_summary` names which Workspaces turned a
 * connector skill off. Only the files listed here may name the table (or its Drizzle binding),
 * and only the listed callers may use the module that reads and writes it. Scans every tracked
 * source; test code and migrations are not scanned.
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The only module that writes or reads the table. */
const MODULE = "services/server/src/connectors/skill-sync/optout-summary.ts";

/** The only files that may name the table, with why. */
const ALLOWED_NAMERS: Readonly<Record<string, string>> = {
  "packages/db/src/schema/connector-skill-optout-summary.ts": "the definition",
  "packages/db/src/tenancy/connectors.ts": "the tenancy registry (site-wide, team-referencing)",
  "packages/db/src/deletion-plan.ts": "its disposition in a Workspace deletion",
  [MODULE]: "the only writer and reader",
};

/** The only files that may call the module's functions, with why. */
const ALLOWED_CALLERS: Readonly<Record<string, string>> = {
  "services/server/src/connectors/skill-sync/run.ts": "the sync job, per Workspace in withTeam()",
  "services/server/src/connectors/skill-sync/workspace.ts": "Turn off / Turn on again",
  "services/server/src/workspace-deletion/settlement.ts": "a deleted Workspace's rows dropped",
  "services/server/src/routes/site-connectors/skills.ts": "the Site admin read (Catalog page)",
};

const SOURCE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|sql|sh|bash|py)$/;
const TEST_CODE = /(?:\.test\.[a-z]+$|(?:^|\/)(?:testing|test-support|__tests__)\/)/;
const MIGRATION = /^packages\/db\/drizzle\//;
const NAMES_TABLE = /connector_skill_optout_summary|connectorSkillOptoutSummary/i;
const USES_MODULE =
  /\b(?:refreshOptoutSummary|dropOptoutSummaryOf|optoutSummaryFor)\b|\/optout-summary\.js/;

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

/** Whether `source` names the table anywhere, comments included (a SQL string may hide in one). */
function namesTable(source: string): boolean {
  return NAMES_TABLE.test(source);
}

/** Whether `source` uses the module (an import of it or a call of its functions). */
function usesModule(source: string): boolean {
  return USES_MODULE.test(withoutComments(source));
}

function trackedSources(): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  return out
    .split("\0")
    .filter(
      (f) =>
        SOURCE.test(f) && !TEST_CODE.test(f) && !MIGRATION.test(f) && !f.includes("node_modules/"),
    );
}

describe("the connector skill opt-out summary's readers and writers (KOBE-1027)", () => {
  it("recognises the table and the module's use", () => {
    expect(namesTable("SELECT * FROM connector_skill_optout_summary")).toBe(true);
    expect(namesTable(`import { connectorSkillOptoutSummary } from "@kaiju/db";`)).toBe(true);
    expect(namesTable("SELECT * FROM team_skill_optouts")).toBe(false);
    expect(usesModule(`import { optoutSummaryFor } from "./optout-summary.js";`)).toBe(true);
    expect(usesModule("await refreshOptoutSummary(tx, t, c)")).toBe(true);
    expect(usesModule("// refreshOptoutSummary\n/* dropOptoutSummaryOf */")).toBe(false);
  });

  it("only the listed files name the table", () => {
    const files = trackedSources();
    expect(files.length).toBeGreaterThan(500);
    const namers = files.filter((f) => namesTable(readFileSync(`${ROOT}${f}`, "utf8")));
    expect(
      namers.filter((f) => !Object.hasOwn(ALLOWED_NAMERS, f)),
      "a new reader or writer of the opt-out summary: get it reviewed and listed (CLAUDE.md, KOBE-1027)",
    ).toEqual([]);
    expect(Object.keys(ALLOWED_NAMERS).filter((f) => !namers.includes(f))).toEqual([]);
  });

  it("only the listed files use the module that reads and writes it", () => {
    const files = trackedSources().filter((f) => f !== MODULE);
    const callers = files.filter((f) => usesModule(readFileSync(`${ROOT}${f}`, "utf8")));
    expect(
      callers.filter((f) => !Object.hasOwn(ALLOWED_CALLERS, f)),
      "a new caller of the opt-out summary: get it reviewed and listed (CLAUDE.md, KOBE-1027)",
    ).toEqual([]);
    expect(Object.keys(ALLOWED_CALLERS).filter((f) => !callers.includes(f))).toEqual([]);
  });

  it("CLAUDE.md lists the exception and this guard", () => {
    const claude = readFileSync(`${ROOT}CLAUDE.md`, "utf8");
    expect(claude).toContain("(KOBE-1020/1027, user-approved 2026-12-20)");
    expect(claude).toContain(`\`${MODULE}\``);
    expect(claude).toContain("`packages/db/src/connector-skill-optout-summary.test.ts`");
  });
});

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * One function decides a member's role on a project or shared folder (`loadAccess`, `decide`) and
 * one its save mode (`saveModeOf`, handed out as `access.saveMode`), KOBE-1201. A path that read
 * the rows itself would miss a folder's rules (open to contributors, no conversations, reverts for
 * owners), so every other server source that names them is listed here with its reason.
 */
const ROOT = fileURLToPath(new URL("../", import.meta.url));

const ROLE: Readonly<Record<string, string>> = {
  "projects/access.ts": "the rule itself",
  "projects/repository.ts": "reads and writes the people; lists go through decide()",
  "projects/offboard.ts": "ends a leaving member's rows",
  "git/transport.ts": "Repos only, never folders",
  "git-tools/execute.ts": "Repos only, never folders",
  "memory/suggestions/rows.ts": "project memory: a folder has none",
  "notifications/memory.ts": "project memory: a folder has none",
};
const SAVE_MODE: Readonly<Record<string, string>> = {
  "projects/save-mode.ts": "the rule itself",
  "projects/access.ts": "hands it out as access.saveMode",
  "projects/repository.ts": "creates with it and answers it",
  "projects/switch-save-mode.ts": "switches it",
  "routes/projects/core.ts": "asks the sandboxes to sync before a switch",
  "projects/checkouts.ts": "saveModeOf on the caller's locked row",
  "git/conversion/runner.ts": "a converted project goes to review",
  "retention/project-history.ts": "saveModeOf on the locked row: the job has no member to ask for",
};

const sources = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  cwd: ROOT,
  encoding: "utf8",
})
  .split("\n")
  .filter(
    (f) => f.endsWith(".ts") && !/\.test\.ts$|test-helpers\.ts$|^testing\/|^openapi\//.test(f),
  );

/** The source without comments. */
const code = (file: string) =>
  readFileSync(`${ROOT}${file}`, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const naming = (pattern: RegExp) => sources.filter((f) => pattern.test(code(f))).sort();

describe("who decides a project's role and save mode (KOBE-1201)", () => {
  it("only reviewed files read project people or rights themselves", () => {
    const pattern =
      /\b(?:project_members|projectMembers|projectPermissions|effectiveProjectRole)\b/;
    expect(naming(pattern)).toEqual(Object.keys(ROLE).sort());
  });

  it("only reviewed files read the stored save mode", () => {
    const pattern = /\b(?:save_mode|saveModeOf)\b|(?<!access\.)\bsaveMode\b/;
    expect(naming(pattern)).toEqual(Object.keys(SAVE_MODE).sort());
  });
});

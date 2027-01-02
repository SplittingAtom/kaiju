import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * When a member opened a shared folder is theirs alone (KOBE-1207): one server source names the
 * table, and only these call it, each with the signed-in member's own id (`viewerOf`).
 */
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const sources = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  cwd: ROOT,
  encoding: "utf8",
})
  .split("\n")
  .filter((f) => f.endsWith(".ts") && !/\.test\.ts$/.test(f));
const naming = (pattern: RegExp) =>
  sources.filter((f) => pattern.test(readFileSync(`${ROOT}${f}`, "utf8"))).sort();

describe("who reads folder visits", () => {
  it("only projects/folder-visits.ts names the table", () => {
    expect(naming(/\bfolder_visits\b|\bfolderVisits\b/)).toEqual(["projects/folder-visits.ts"]);
  });

  it("only the member's own routes use it", () => {
    expect(naming(/projects\/folder-visits\.js|\.\/folder-visits\.js/)).toEqual([
      "routes/projects/changes.ts",
      "routes/projects/core.ts",
    ]);
  });
});

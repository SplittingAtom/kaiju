import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * KOBE-1199: project history has one write path and one prune path. A commit deleted elsewhere
 * would leave file rows no version has, and a file row written or deleted elsewhere could change
 * what a kept version contains.
 */
const SRC = path.resolve(import.meta.dirname, "..");
const OWNER = "projects/file-versions.ts";

const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
  .map((f) => f.split(path.sep).join("/"));

const naming = (pattern: RegExp) =>
  sources.filter((f) => pattern.test(readFileSync(path.join(SRC, f), "utf8")));

describe("project history storage (KOBE-1199)", () => {
  it("only file-versions.ts deletes commits or changes file rows", () => {
    expect(naming(/DELETE\s+FROM\s+"?project_commits\b/i)).toEqual([OWNER]);
    expect(naming(/DELETE\s+FROM\s+"?project_tree_entries\b/i)).toEqual([OWNER]);
    expect(naming(/UPDATE\s+"?project_tree_entries\b/i)).toEqual([OWNER]);
    expect(naming(/INSERT\s+INTO\s+"?project_tree_entries\b/i)).toEqual([OWNER]);
    expect(naming(/\.(insert|update|delete)\(\s*(projectTreeEntries|projectCommits)\b/)).toEqual(
      [],
    );
  });

  it("only file-versions.ts knows the ranges", () => {
    expect(naming(/\b(until_seq|untilSeq)\b/)).toEqual([OWNER]);
  });
});

import { describe, expect, it } from "vitest";
import { compare } from "./compare.js";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const ours = (...versions: [string, string][]) => ({
  kind: "ours" as const,
  versions: versions.map(([semver, packageHash]) => ({ semver, packageHash })),
});

describe("what a repository's skill is to the Catalog (KOBE-1188)", () => {
  it.each([
    ["a name nobody has", { kind: "free" as const }, "1.0.0", A, "new", undefined],
    ["another skill's name", { kind: "taken" as const }, "1.0.0", A, "conflicting", "name_taken"],
    ["the same files", ours(["1.0.0", A]), "1.0.0", A, "unchanged", undefined],
    ["a higher version", ours(["1.9.0", A]), "1.10.0", B, "newer", undefined],
    ["changed files, same version", ours(["1.0.0", A]), "1.0.0", B, "invalid", "version_reused"],
    [
      "changed files under an older version the Catalog had",
      ours(["1.0.0", A], ["2.0.0", B]),
      "1.0.0",
      C,
      "invalid",
      "version_reused",
    ],
    ["a lower version", ours(["1.2.0", A]), "1.1.0", B, "invalid", "version_not_newer"],
    ["files of an older version", ours(["1.0.0", A], ["1.1.0", B]), "1.0.0", A, "unchanged"],
  ] as const)("%s", (_what, catalog, semver, packageHash, state, problem?: string) => {
    const r = compare("notes", { semver, packageHash }, catalog);
    expect(r.state).toBe(state);
    expect(r.problem?.code).toBe(problem);
  });

  it("says whose name it is (KOBE-1198)", () => {
    const message = (reserved: boolean) =>
      compare("notes", { semver: "1.0.0", packageHash: A }, { kind: "taken", reserved }).problem
        ?.message;
    expect(message(false)).toMatch(/^Your Catalog already has a skill named notes\./);
    expect(message(true)).toMatch(/^notes is the name of one of Kaiju's own skills/);
  });
});

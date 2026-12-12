import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { validateZipBundle, type ValidBundle } from "../bundle.js";
import { proposedManifest, withManifest } from "./package.js";
import { batchSchema, columnOf } from "./types.js";

/** QuickSetup's pure parts (KOBE-993): the generated kaiju.skill.yaml (QS-4) and the wire rules. */

function bundle(frontmatter = ""): ValidBundle {
  const valid = validateZipBundle(
    zipSync({
      "SKILL.md": strToU8(
        `---\nname: notes\ndescription: Takes notes.\n${frontmatter}---\n# notes\n`,
      ),
      "evals/cases.yaml": strToU8("cases: []\n"),
    }),
  );
  if (!valid.ok) throw new Error(valid.error.message);
  return valid.value;
}

const ID = "6f1c1c1e-4f1a-4c39-9d1e-3b9f7c0d2a11";

describe("the generated kaiju.skill.yaml (QS-4)", () => {
  it("proposes name, description, 1.0.0, the skill's license or Proprietary, the changelog", () => {
    expect(proposedManifest(bundle())).toEqual({
      summary: "Takes notes.",
      version: "1.0.0",
      license: "Proprietary",
      changelog: "Published via QuickSetup",
    });
    expect(proposedManifest(bundle("license: MIT\n")).license).toBe("MIT");
  });

  it("writes it into the package, keeps the runtime zip and the evals", () => {
    const b = bundle();
    const built = withManifest(b, { ...proposedManifest(b), version: "2.1.0" });
    if (!built.ok) throw new Error(built.refusal.message);
    expect(built.bundle.manifest).toMatchObject({
      name: "notes",
      version: "2.1.0",
      license: "Proprietary",
      changelog: "Published via QuickSetup",
    });
    expect(built.bundle.zip).toEqual(b.zip);
    expect(built.bundle.packageHash).not.toBe(b.packageHash);
  });
});

describe("the batch (QS-6)", () => {
  const add = { id: "a", op: "add", ref: { kind: "personal", skillId: ID }, to: "catalog" };

  it("maps tiles to columns", () => {
    expect(columnOf("catalog")).toBe("catalog");
    expect(columnOf("team_install")).toBe("team");
    expect(columnOf("team_skill")).toBe("team");
    expect(columnOf("personal")).toBe("mine");
  });

  it("accepts adds, moves and removes; refuses a placement into its own column", () => {
    expect(batchSchema.safeParse({ changes: [add] }).success).toBe(true);
    expect(batchSchema.safeParse({ changes: [{ ...add, to: "mine" }] }).success).toBe(false);
    expect(batchSchema.safeParse({ changes: [{ ...add, op: "remove" }] }).success).toBe(false);
    const remove = { id: "r", op: "remove", ref: { kind: "catalog", skillId: ID } };
    expect(batchSchema.safeParse({ changes: [remove] }).success).toBe(true);
  });

  it("needs a Workspace for changes that touch it, and unique ids", () => {
    const team = { ...add, to: "team" };
    expect(batchSchema.safeParse({ changes: [team] }).success).toBe(false);
    expect(batchSchema.safeParse({ teamId: ID, changes: [team] }).success).toBe(true);
    expect(batchSchema.safeParse({ changes: [add, add] }).success).toBe(false);
  });
});

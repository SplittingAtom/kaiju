import { describe, expect, it } from "vitest";
import { argPatternSchema } from "./glob.js";
import { saveRulePattern, saveRuleTarget } from "./save-rules.js";

const ID = "5b1c0f52-8f6e-4a34-9d57-3a6e0c1f2b44";

describe("what a rule for save_shared_files covers (KOBE-1212)", () => {
  it.each([{ id: ID }, "all_folders"] as const)("round trip: %j", (target) => {
    const pattern = saveRulePattern(target);
    expect(argPatternSchema.parse(pattern)).toEqual(pattern);
    expect(saveRuleTarget(pattern)).toEqual(target);
  });

  it.each([
    undefined,
    null,
    {},
    { "/folder": "/workspace/projects/research" },
    { "/place/slug": "research" },
    { "/place/id": "*" },
    { "/place/id": `${ID.slice(0, -1)}?` },
    { "/place/id": ID.toUpperCase() },
    { "/place/kind": "project" },
    { "/place/kind": "*" },
    { "/place/kind": "folder", "/place/id": ID },
    { "/place/id": ID, "/folder": "/workspace/projects/research" },
  ])("nothing else is one: %j", (pattern) => {
    expect(saveRuleTarget(pattern)).toBeUndefined();
  });
});

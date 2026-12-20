import { describe, expect, it } from "vitest";
import {
  changedDraftFields,
  draftField,
  isWideningField,
  withDraftField,
  type AgentDraftState,
} from "./draft-fields.js";

const base: AgentDraftState = {
  frontmatter: { name: "Helper", tools: { allow: ["read"], deny: ["bash"] }, starters: ["Hi"] },
  prompt: "Be brief.",
  memory: null,
};

describe("agent draft fields", () => {
  it("reads and replaces fields without touching the original", () => {
    const next = withDraftField(base, "tools.allow", ["read", "grep"]);
    expect(draftField(next, "tools.allow")).toEqual(["read", "grep"]);
    expect(draftField(next, "tools.deny")).toEqual(["bash"]);
    expect(draftField(base, "tools.allow")).toEqual(["read"]);
  });

  it("removes a key with undefined and drops an empty tools object", () => {
    const noAllow = withDraftField(base, "tools.allow", undefined);
    const noTools = withDraftField(noAllow, "tools.deny", undefined);
    expect(noTools.frontmatter).not.toHaveProperty("tools");
    expect(withDraftField(base, "starters", undefined).frontmatter).not.toHaveProperty("starters");
  });

  it("names the changed fields, comparing values canonically", () => {
    const next = withDraftField(withDraftField(base, "prompt", "Be kind."), "memory", "off");
    expect(changedDraftFields(base, next)).toEqual(["prompt", "memory"]);
    const reordered: AgentDraftState = {
      ...base,
      frontmatter: { starters: ["Hi"], tools: { deny: ["bash"], allow: ["read"] }, name: "Helper" },
    };
    expect(changedDraftFields(base, reordered)).toEqual([]);
  });

  it("knows the widening fields", () => {
    expect(isWideningField("connectors")).toBe(true);
    expect(isWideningField("memory")).toBe(true);
    expect(isWideningField("prompt")).toBe(false);
    expect(isWideningField("skills")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { draftDiff, fieldLabel } from "./draft-diff";

const state = (frontmatter: Record<string, unknown>, prompt = "Be brief.", memory = null) => ({
  rev: 1,
  frontmatter,
  prompt,
  memory,
});

describe("draftDiff (KOBE-1031, spec 5.2)", () => {
  it("line-diffs text fields and names the field by its builder label", () => {
    const before = state({ name: "Triage" }, "Be brief.\nBe kind.");
    const after = state({ name: "Triage" }, "Be brief.\nBe exact.");
    const [prompt] = draftDiff(before, after, ["prompt"]);
    expect(prompt?.label).toBe("Instructions");
    expect(prompt?.kind).toBe("text");
    expect(prompt?.kind === "text" && prompt.rows).toEqual([
      { kind: "same", text: "Be brief." },
      { kind: "removed", text: "Be kind." },
      { kind: "added", text: "Be exact." },
    ]);
  });

  it("shows codemode as off and on (KOBE-1076)", () => {
    const [diff] = draftDiff(state({ name: "T" }), state({ name: "T", codemode: true }), [
      "codemode",
    ]);
    expect(diff).toMatchObject({
      label: "Codemode",
      rows: [
        { kind: "removed", text: "off" },
        { kind: "added", text: "on" },
      ],
    });
  });

  it("lists added and removed entries of list fields", () => {
    const before = state({ name: "T", tools: { allow: ["read", "mcp__jira__search"] } });
    const after = state({
      name: "T",
      tools: { allow: ["read", "mcp__jira__*"] },
      starters: ["Hi"],
    });
    const diff = draftDiff(before, after, ["tools.allow", "starters"]);
    expect(diff).toEqual([
      {
        field: "tools.allow",
        label: "Allowed tools",
        kind: "list",
        added: ["mcp__jira__*"],
        removed: ["mcp__jira__search"],
      },
      { field: "starters", label: "Starters", kind: "list", added: ["Hi"], removed: [] },
    ]);
  });

  it("reads exclusive skills, every connector and memory", () => {
    const before = state({ name: "T", skills: ["sql"], connectors: ["jira"] });
    const after = {
      ...state({ name: "T", skills: { exclusive: ["sql", "csv"] }, connectors: "all" }),
      memory: "off" as const,
    };
    const diff = draftDiff(before, after, ["skills", "connectors", "memory"]);
    expect(diff[0]).toMatchObject({ kind: "list", added: ["csv"], removed: [] });
    expect(diff[1]).toMatchObject({ kind: "list", added: ["every connector"], removed: ["jira"] });
    expect(diff[2]).toMatchObject({ kind: "text", label: "Memory" });
  });

  it("against no earlier revision, shows every value as added", () => {
    const [name] = draftDiff(null, state({ name: "Triage" }), ["name"]);
    expect(name?.kind === "text" && name.rows).toEqual([{ kind: "added", text: "Triage" }]);
  });

  it("labels unknown fields by their name", () => {
    expect(fieldLabel("scenarios")).toBe("scenarios");
  });
});

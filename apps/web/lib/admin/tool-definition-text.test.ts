import { describe, expect, it } from "vitest";
import { lineDiff } from "../apps/line-diff";
import type { ToolDefinition } from "./api/site/connectors";
import { sortedJson, toolDefinitionText, visibilityText } from "./tool-definition-text";

const def: ToolDefinition = {
  description: "Finds an issue",
  inputSchema: { type: "object", properties: { b: { type: "string" }, a: { type: "number" } } },
  annotations: { title: "T", readOnlyHint: true, destructiveHint: false },
  ui: { resourceUri: "ui://x/y", visibility: ["model"] },
  headers: [{ argument: "region", header: "Mcp-Param-Region" }],
};

describe("toolDefinitionText", () => {
  it("lists the fields in a fixed order, schema last", () => {
    const lines = toolDefinitionText(def).split("\n");
    expect(lines.slice(0, 6)).toEqual([
      "Description: Finds an issue",
      "Risk hints: destructiveHint: false, readOnlyHint: true",
      "Visible to: the model only",
      "Sent as headers: region → Mcp-Param-Region",
      "App template: ui://x/y",
      "Input schema:",
    ]);
    expect(lines[6]).toBe("{");
  });

  it("leaves the annotation title out and says none for empty parts", () => {
    const text = toolDefinitionText({
      description: "",
      inputSchema: {},
      annotations: { title: "T" },
    });
    expect(text).toContain("Description: (no description)");
    expect(text).toContain("Risk hints: none");
    expect(text).toContain("Sent as headers: none");
    expect(text).toContain("App template: none");
    expect(text).toContain("Visible to: the model and apps (default)");
  });

  it("sorts schema keys recursively, so key order alone is no change", () => {
    const reordered: ToolDefinition = {
      ...def,
      inputSchema: { properties: { a: { type: "number" }, b: { type: "string" } }, type: "object" },
      annotations: { destructiveHint: false, readOnlyHint: true, title: "T" },
    };
    const diff = lineDiff(toolDefinitionText(def), toolDefinitionText(reordered));
    expect(diff.every((l) => l.kind === "same")).toBe(true);
  });

  it("shows a real change as removed and added lines", () => {
    const diff = lineDiff(
      toolDefinitionText(def),
      toolDefinitionText({ ...def, description: "New" }),
    );
    expect(diff.filter((l) => l.kind === "removed").map((l) => l.text)).toEqual([
      "Description: Finds an issue",
    ]);
    expect(diff.filter((l) => l.kind === "added").map((l) => l.text)).toEqual(["Description: New"]);
  });
});

describe("helpers", () => {
  it("sortedJson keeps array order", () => {
    expect(sortedJson({ b: [2, 1], a: 1 })).toBe('{\n  "a": 1,\n  "b": [\n    2,\n    1\n  ]\n}');
  });
  it("visibilityText", () => {
    expect(visibilityText([])).toBe("nobody");
    expect(visibilityText(["model", "app"])).toBe("the model and apps only");
  });
});

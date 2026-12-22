import { describe, expect, it } from "vitest";
import { lineDiff } from "../apps/line-diff";
import type { PromptDefinition } from "./api/site/connector-prompts";
import { promptDefinitionText } from "./prompt-definition-text";

const def: PromptDefinition = {
  name: "summarize",
  title: "Summarize a table",
  description: "Writes a summary request.",
  arguments: [
    { name: "table", title: "Table", description: "The table", required: true },
    { name: "style", required: false },
  ],
};

describe("promptDefinitionText (KOBE-1043)", () => {
  it("lists title, description and each field in a fixed order", () => {
    expect(promptDefinitionText(def).split("\n")).toEqual([
      "Title: Summarize a table",
      "Description: Writes a summary request.",
      "Fields:",
      "  table (required), shown as Table: The table",
      "  style (optional)",
    ]);
  });

  it("says none for missing parts", () => {
    expect(promptDefinitionText({ name: "x", arguments: [] }).split("\n")).toEqual([
      "Title: (no title)",
      "Description: (no description)",
      "Fields: none",
    ]);
  });

  it("shows a changed field as one removed and one added line", () => {
    const changed: PromptDefinition = {
      ...def,
      arguments: [def.arguments[0]!, { name: "style", required: true }],
    };
    const diff = lineDiff(promptDefinitionText(def), promptDefinitionText(changed));
    expect(diff.filter((l) => l.kind === "removed").map((l) => l.text)).toEqual([
      "  style (optional)",
    ]);
    expect(diff.filter((l) => l.kind === "added").map((l) => l.text)).toEqual([
      "  style (required)",
    ]);
  });
});

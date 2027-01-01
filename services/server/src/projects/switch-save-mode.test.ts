import { describe, expect, it } from "vitest";
import { saveModeOf } from "./save-mode.js";
import { uncommittedMessage } from "./switch-save-mode.js";

describe("save mode rules (KOBE-1201)", () => {
  it("a folder is direct and a Repo is review, whatever the row says", () => {
    expect(saveModeOf({ kind: "folder", saveMode: "review" })).toBe("direct");
    expect(saveModeOf({ kind: "repo", saveMode: "direct" })).toBe("review");
    expect(saveModeOf({ kind: "project", saveMode: "direct" })).toBe("direct");
    expect(saveModeOf({ kind: "project", saveMode: "review" })).toBe("review");
  });

  it("names who has uncommitted changes, at most five", () => {
    const people = ["Ana", "Bo", "Cy", "Di", "Ed", "Fi", "Gus"].map((name) => ({ id: name, name }));
    expect(uncommittedMessage(people.slice(0, 1))).toMatch(/^Ana has uncommitted changes/);
    expect(uncommittedMessage(people.slice(0, 2))).toMatch(/^Ana and Bo have /);
    expect(uncommittedMessage(people)).toMatch(/^Ana, Bo, Cy, Di, Ed and 2 others have /);
  });
});

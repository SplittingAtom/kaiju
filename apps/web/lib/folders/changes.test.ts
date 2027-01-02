import { describe, expect, it } from "vitest";
import { changesInShort, changesInWords, countMarks } from "./changes";

describe("marks in words (KOBE-1207)", () => {
  it("names how many files are new and updated", () => {
    expect(changesInWords(undefined)).toBeUndefined();
    expect(changesInWords({ new: 0, updated: 0 })).toBeUndefined();
    expect(changesInWords({ new: 1, updated: 0 })).toBe("1 new file");
    expect(changesInWords({ new: 2, updated: 1 })).toBe("2 new files, 1 updated file");
    expect(changesInShort({ new: 2, updated: 0 })).toBe("2 new");
    expect(changesInShort({ new: 0, updated: 1 })).toBe("1 updated");
    expect(changesInShort({ new: 2, updated: 1 })).toBe("3 changed");
  });

  it("counts below one folder only", () => {
    const marks = new Map([
      ["a/x.md", "new"],
      ["a/b/y.md", "updated"],
      ["ab/z.md", "new"],
      ["a", "new"],
    ] as const);
    expect(countMarks(marks, "a")).toEqual({ new: 1, updated: 1 });
  });
});

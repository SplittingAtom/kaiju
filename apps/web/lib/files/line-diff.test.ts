import { describe, expect, it } from "vitest";
import {
  DIFF_CONTEXT_LINES,
  DIFF_RENDER_MAX_ROWS,
  displayRows,
  lineDiff,
  splitLines,
} from "./line-diff";

const kinds = (a: string, b: string) => lineDiff(a, b).map((r) => `${r.kind}:${r.text}`);

describe("lineDiff", () => {
  it("shows a new file as all added", () => {
    expect(kinds("", "a\nb\n")).toEqual(["added:a", "added:b"]);
  });
  it("keeps common lines and marks a changed one", () => {
    expect(kinds("a\nb\nc\n", "a\nB\nc\n")).toEqual(["same:a", "removed:b", "added:B", "same:c"]);
  });
  it("finds inserts and deletes in the middle", () => {
    expect(kinds("a\nx\nb\ny\nc", "a\nb\nz\nc")).toEqual([
      "same:a",
      "removed:x",
      "same:b",
      "removed:y",
      "added:z",
      "same:c",
    ]);
  });
  it("is empty for equal texts and handles a trailing newline", () => {
    expect(lineDiff("a\n", "a\n").every((r) => r.kind === "same")).toBe(true);
    expect(splitLines("a\n")).toEqual(["a"]);
    expect(splitLines("")).toEqual([]);
  });
  it("falls back to remove-all then add-all for a huge rewrite", () => {
    const a = Array.from({ length: 2500 }, (_, i) => `a${i}`).join("\n");
    const b = Array.from({ length: 2500 }, (_, i) => `b${i}`).join("\n");
    const rows = lineDiff(a, b);
    expect(rows.filter((r) => r.kind === "removed")).toHaveLength(2500);
    expect(rows.filter((r) => r.kind === "added")).toHaveLength(2500);
  });
});

describe("displayRows (KOBE-943: what the card renders of a large diff)", () => {
  const same = (n: number, tag = "s") =>
    Array.from({ length: n }, (_, i) => ({ kind: "same" as const, text: `${tag}${i}` }));
  const added = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ kind: "added" as const, text: `a${i}` }));

  it("renders a diff up to the row limit as it is", () => {
    const rows = [...same(DIFF_RENDER_MAX_ROWS - 1), ...added(1)];
    expect(displayRows(rows)).toEqual(rows);
  });

  it("beyond the limit, folds unchanged runs to their context lines", () => {
    const rows = [...same(5000, "x"), ...added(2), ...same(5000, "y")];
    const shown = displayRows(rows);
    expect(shown).toEqual([
      { kind: "skipped", count: 5000 - DIFF_CONTEXT_LINES },
      ...same(5000, "x").slice(-DIFF_CONTEXT_LINES),
      ...added(2),
      ...same(5000, "y").slice(0, DIFF_CONTEXT_LINES),
      { kind: "skipped", count: 5000 - DIFF_CONTEXT_LINES },
    ]);
  });

  it("never renders more than the limit: the rest is one row saying how many lines", () => {
    const rows = added(512 * 1024); // a 512 KiB proposal of empty lines, all new
    const shown = displayRows(rows);
    expect(shown).toHaveLength(DIFF_RENDER_MAX_ROWS + 1);
    expect(shown.at(-1)).toEqual({ kind: "more", count: 512 * 1024 - DIFF_RENDER_MAX_ROWS });
  });
});

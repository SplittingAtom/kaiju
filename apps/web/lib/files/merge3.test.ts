import { describe, expect, it } from "vitest";
import { merge3 } from "./merge3";

describe("merge3 (KOBE-878, html-iteration HI10)", () => {
  const base = "a\nb\nc\nd\ne\nf\n";

  it("applies both sides' changes when they do not overlap", () => {
    const ours = "a\nB\nc\nd\ne\nf\n"; // the file changed since: line 2
    const theirs = "a\nb\nc\nd\nE\nf\ng\n"; // the proposal: line 5, and a new last line
    expect(merge3(base, ours, theirs)).toEqual({
      ok: true,
      text: "a\nB\nc\nd\nE\nf\ng\n",
    });
  });

  it("refuses changes to the same lines, and changes that touch", () => {
    expect(merge3(base, "a\nX\nc\nd\ne\nf\n", "a\nY\nc\nd\ne\nf\n")).toEqual({ ok: false });
    // Adjacent lines count as overlapping: a merge there is a guess.
    expect(merge3(base, "a\nX\nc\nd\ne\nf\n", "a\nb\nY\nd\ne\nf\n")).toEqual({ ok: false });
    // Both insert at the same place.
    expect(merge3(base, "x\na\nb\nc\nd\ne\nf\n", "y\na\nb\nc\nd\ne\nf\n")).toEqual({ ok: false });
  });

  it("takes the same change made on both sides once", () => {
    const same = "a\nb\nC\nd\ne\nf\n";
    expect(merge3(base, same, same)).toEqual({ ok: true, text: same });
  });

  it("keeps one side when the other did not change, and deletions merge", () => {
    expect(merge3(base, base, "a\nf\n")).toEqual({ ok: true, text: "a\nf\n" });
    expect(merge3(base, "b\nc\nd\ne\nf\n", "a\nb\nc\nd\ne\n")).toEqual({
      ok: true,
      text: "b\nc\nd\ne\n",
    });
  });

  it("keeps the final newline unless a side changed it", () => {
    expect(merge3("a\nb\nc\nd", "A\nb\nc\nd", "a\nb\nc\nD")).toEqual({
      ok: true,
      text: "A\nb\nc\nD",
    });
    expect(merge3("a\nb\nc\nd", "A\nb\nc\nd", "a\nb\nc\nd\n")).toEqual({
      ok: true,
      text: "A\nb\nc\nd\n",
    });
  });

  it("handles CRLF files line by line", () => {
    expect(merge3("a\r\nb\r\nc\r\nd\r\n", "A\r\nb\r\nc\r\nd\r\n", "a\r\nb\r\nc\r\nD\r\n")).toEqual({
      ok: true,
      text: "A\r\nb\r\nc\r\nD\r\n",
    });
  });
});

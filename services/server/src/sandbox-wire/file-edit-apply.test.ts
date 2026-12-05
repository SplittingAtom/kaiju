import { describe, expect, it } from "vitest";
import { applyFileEdits } from "./file-edit-apply.js";

describe("applyFileEdits (KOBE-879, html-iteration HI11)", () => {
  it("applies the edits in order, each to the text the edits before it left", () => {
    const base = "<h1>Markets</h1>\n<p>Vienna</p>\n<p>Prague</p>\n";
    const out = applyFileEdits(base, [
      { old: "<p>Vienna</p>", new: "<p>Vienna</p>\n<p>Salzburg</p>" },
      { old: "<p>Salzburg</p>\n<p>Prague</p>", new: "<p>Salzburg</p>" },
      { old: "Markets", new: "Christmas Markets" },
    ]);
    expect(out).toEqual({
      ok: true,
      content: "<h1>Christmas Markets</h1>\n<p>Vienna</p>\n<p>Salzburg</p>\n",
    });
  });

  it("replaces literally: `$` patterns in the new text are not expanded", () => {
    expect(applyFileEdits("price: X", [{ old: "X", new: "$& $1 $$" }])).toEqual({
      ok: true,
      content: "price: $& $1 $$",
    });
  });

  it("deletes with an empty new text", () => {
    expect(applyFileEdits("a-b-c", [{ old: "-b", new: "" }])).toEqual({ ok: true, content: "a-c" });
  });

  it("fails on a missing match, naming the edit by its index and an excerpt", () => {
    const out = applyFileEdits("one two", [
      { old: "one", new: "1" },
      { old: "three", new: "3" },
    ]);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.index).toBe(1);
    expect(out.reason).toBe("missing");
    expect(out.message).toContain("edits[1]");
    expect(out.message).toContain('"three"');
    expect(out.message).toMatch(/not found/i);
  });

  it("fails on a non-unique match, overlapping ones included", () => {
    const twice = applyFileEdits("<li>x</li><li>y</li>", [{ old: "<li>", new: "<li class=a>" }]);
    expect(twice).toMatchObject({ ok: false, index: 0, reason: "not_unique" });
    if (!twice.ok) expect(twice.message).toMatch(/2 times/);
    const overlap = applyFileEdits("aaa", [{ old: "aa", new: "b" }]);
    expect(overlap).toMatchObject({ ok: false, index: 0, reason: "not_unique" });
  });

  it("matches after earlier edits, so a later edit can find what an earlier one made", () => {
    expect(
      applyFileEdits("x", [
        { old: "x", new: "yy" },
        { old: "yy", new: "z" },
      ]),
    ).toEqual({
      ok: true,
      content: "z",
    });
  });

  it("cuts a long excerpt and shows line breaks", () => {
    const old = `${"a".repeat(200)}\nb`;
    const out = applyFileEdits("nothing", [{ old, new: "" }]);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.message.length).toBeLessThan(300);
    expect(out.message).toContain("…");
    expect(out.message).not.toContain("\n");
  });
});

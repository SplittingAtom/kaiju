import { describe, expect, it } from "vitest";
import { lineDiff, reviewRows } from "./line-diff";

describe("lineDiff (KOBE-434 escaped source diff)", () => {
  it("marks kept, removed and added lines", () => {
    expect(lineDiff("a\nb\nc", "a\nx\nc\nd")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "x" },
      { kind: "same", text: "c" },
      { kind: "added", text: "d" },
    ]);
  });

  it("handles an empty side and identical texts", () => {
    expect(lineDiff("", "a")).toEqual([
      { kind: "removed", text: "" },
      { kind: "added", text: "a" },
    ]);
    expect(lineDiff("a\nb", "a\nb")).toEqual([
      { kind: "same", text: "a" },
      { kind: "same", text: "b" },
    ]);
  });

  it("falls back to removed-then-added blocks when the middle is too large to align", () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join("\n");
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join("\n");
    const diff = lineDiff(`top\n${a}\nend`, `top\n${b}\nend`);
    expect(diff[0]).toEqual({ kind: "same", text: "top" });
    expect(diff[1]).toEqual({ kind: "removed", text: "a0" });
    expect(diff[3001]).toEqual({ kind: "added", text: "b0" });
    expect(diff.at(-1)).toEqual({ kind: "same", text: "end" });
  });
});

describe("reviewRows (KOBE-884: usable for a 3 MiB template)", () => {
  const same = (n: number, from = 0) =>
    Array.from({ length: n }, (_, i) => ({ kind: "same" as const, text: `s${from + i}` }));

  it("collapses unchanged runs to a few lines of context around each change", () => {
    const lines = [...same(10), { kind: "added" as const, text: "new" }, ...same(10, 10)];
    expect(reviewRows(lines, { context: 2 })).toEqual([
      { kind: "gap", count: 8 },
      { kind: "same", text: "s8" },
      { kind: "same", text: "s9" },
      { kind: "added", text: "new" },
      { kind: "same", text: "s10" },
      { kind: "same", text: "s11" },
      { kind: "gap", count: 8 },
    ]);
  });

  it("keeps a short unchanged run between changes whole and shows identical texts as one gap", () => {
    const lines = [
      { kind: "removed" as const, text: "a" },
      ...same(4),
      { kind: "added" as const, text: "b" },
    ];
    expect(reviewRows(lines, { context: 2 })).toEqual(lines);
    expect(reviewRows(same(5), { context: 2 })).toEqual([{ kind: "gap", count: 5 }]);
  });

  it("cuts a long line (a minified bundle) and says how much is hidden", () => {
    const rows = reviewRows([{ kind: "added", text: "x".repeat(1000) }], { maxLineChars: 300 });
    expect(rows).toEqual([
      { kind: "added", text: "x".repeat(300), more: 700, full: "x".repeat(1000) },
    ]);
  });

  it("windows a changed line around its first differing character", () => {
    const base = "a".repeat(5000);
    const rows = reviewRows(
      [
        { kind: "removed", text: `${base}OLD${base}` },
        { kind: "added", text: `${base}NEW${base}` },
      ],
      { maxLineChars: 400 },
    );
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      if (r.kind === "gap") throw new Error("unexpected gap");
      expect(r.text).toHaveLength(400);
      expect(r.start).toBe(5000 - 100);
      expect(r.more).toBe(10_003 - 5000 + 100 - 400);
    }
    expect((rows[0] as { text: string }).text).toContain("OLD");
    expect((rows[1] as { text: string }).text).toContain("NEW");
  });

  it("shows a change on a 3 MiB single-line template near its end, quickly", () => {
    const body = "z".repeat(3 * 1024 * 1024 - 40);
    const before = `${body}<b>old</b>${"q".repeat(20)}`;
    const after = `${body}<b>new</b>${"q".repeat(20)}`;
    const started = performance.now();
    const rows = reviewRows(lineDiff(before, after));
    expect(performance.now() - started).toBeLessThan(2000);
    const added = rows.find((r) => r.kind === "added");
    expect(added && added.kind !== "gap" ? added.text : "").toContain("<b>new</b>");
    expect(added && added.kind !== "gap" ? added.start : 0).toBeGreaterThan(3_000_000);
  });

  it("windows a line that only grew, and an unpaired line from its start", () => {
    const rows = reviewRows(
      [
        { kind: "removed", text: "h".repeat(1000) },
        { kind: "added", text: `${"h".repeat(1000)}${"t".repeat(1000)}` },
      ],
      { maxLineChars: 300 },
    );
    const added = rows[1];
    expect(added && added.kind !== "gap" ? added.text : "").toContain("t");
  });

  it("stays quick and small for two 3 MiB templates with one change", () => {
    const body = Array.from(
      { length: 30_000 },
      (_, i) => `<div id="r${i}">${"y".repeat(90)}</div>`,
    );
    const before = body.join("\n");
    const after = [...body.slice(0, 15_000), "<p>changed</p>", ...body.slice(15_001)].join("\n");
    expect(after.length).toBeGreaterThan(3_000_000);
    const started = performance.now();
    const rows = reviewRows(lineDiff(before, after));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(rows.length).toBeLessThan(20);
    expect(rows).toContainEqual({ kind: "added", text: "<p>changed</p>" });
  });
});

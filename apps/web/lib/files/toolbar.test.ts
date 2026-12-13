import { describe, expect, it } from "vitest";
import { FOLD, foldTools, type FoldItem } from "./toolbar";

/** KOBE-970: which tools fold into More as the artifact column narrows. */
const layout = (available: number) => ({ available, more: 28, gap: 4, separator: 9 });

// A `.py` file in the HTML-free case and an HTML file, as their editors build the row.
const PY: FoldItem[] = [
  { id: "save", group: "file", width: 28 },
  { id: "save-as", group: "file", width: 28, fold: FOLD.saveAs },
  { id: "history", group: "file", width: 28, fold: FOLD.history },
  { id: "view:rendered", group: "view", width: 28 },
  { id: "view:raw", group: "view", width: 28 },
  { id: "run", group: "run", width: 28, fold: FOLD.run },
  { id: "run-selection", group: "run", width: 28, fold: FOLD.extra },
  { id: "restart", group: "run", width: 28, fold: FOLD.kernel },
];
const HTML: FoldItem[] = [
  { id: "save", group: "file", width: 28 },
  { id: "save-as", group: "file", width: 28, fold: FOLD.saveAs },
  { id: "history", group: "file", width: 28, fold: FOLD.history },
  { id: "view:rendered", group: "view", width: 28 },
  { id: "view:raw", group: "view", width: 28 },
  { id: "width", group: "preview", width: 28, fold: FOLD.preview },
  { id: "zoom", group: "preview", width: 48, fold: FOLD.preview },
  { id: "reload", group: "preview", width: 28, fold: FOLD.preview },
  { id: "pick", group: "preview", width: 28, fold: FOLD.preview },
];

const full = (items: FoldItem[]) =>
  items.reduce((s, i) => s + i.width, 0) +
  (items.length - 1) * 4 +
  (new Set(items.map((i) => i.group)).size - 1) * 9;

/** The order tools fold in as the row shrinks, one pixel at a time. */
function foldOrder(items: FoldItem[]): string[] {
  const order: string[] = [];
  for (let w = full(items); w > 0; w--) {
    for (const id of foldTools(items, layout(w))) if (!order.includes(id)) order.push(id);
  }
  return order;
}

describe("foldTools (KOBE-970)", () => {
  it("folds nothing while the row fits", () => {
    expect([...foldTools(PY, layout(full(PY)))]).toEqual([]);
  });

  it("folds as few as it must, keeping room for More", () => {
    const folded = foldTools(PY, layout(full(PY) - 1));
    // One tool (32 px with its gap) is not enough room for More (32): two fold.
    expect([...folded]).toEqual(["run-selection", "history"]);
  });

  it("folds extras, then History, Save As, the kernel and Run last (TB-6)", () => {
    expect(foldOrder(PY)).toEqual(["run-selection", "history", "save-as", "restart", "run"]);
  });

  it("folds the HTML preview tools first, the rightmost first (TB-3)", () => {
    expect(foldOrder(HTML)).toEqual(["pick", "reload", "zoom", "width", "history", "save-as"]);
  });

  it("never folds Save or the view switch, however narrow", () => {
    const folded = foldTools(HTML, layout(10));
    expect(folded.has("save")).toBe(false);
    expect(folded.has("view:raw")).toBe(false);
    expect(folded.size).toBe(HTML.filter((i) => i.fold !== undefined).length);
  });

  it("drops an emptied group's separator", () => {
    const items: FoldItem[] = [
      { id: "a", group: "one", width: 28 },
      { id: "b", group: "two", width: 28, fold: 1 },
    ];
    // a alone (28) plus More (28) and a gap (4) = 60: fits once b and its separator are gone.
    expect([...foldTools(items, layout(60))]).toEqual(["b"]);
  });

  it("folds a unit together (a viewer's zoom out, level and zoom in)", () => {
    const items: FoldItem[] = [
      { id: "save", group: "a", width: 28 },
      { id: "out", group: "z", width: 28, fold: 21, unit: "zoom" },
      { id: "level", group: "z", width: 40, fold: 21, unit: "zoom" },
      { id: "in", group: "z", width: 28, fold: 21, unit: "zoom" },
      { id: "fit", group: "z", width: 28, fold: 30 },
    ];
    const folded = foldTools(items, layout(170));
    expect([...folded].sort()).toEqual(["in", "level", "out"]);
  });
});

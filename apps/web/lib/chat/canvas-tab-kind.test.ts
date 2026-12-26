import { describe, expect, it } from "vitest";
import { fileTabId } from "../files/preview";
import { canvasTabKind, hiddenTabCount, tabOverlapPx, tabsRightOf } from "./canvas-tab-kind";

/** KOBE-1132 CT-2, CT-3, CT-6: what a canvas tab card shows and how the strip packs them. */
describe("canvasTabKind (CT-3)", () => {
  it("names a file tab by its preview kind", () => {
    expect(canvasTabKind(fileTabId("docs/report.pdf"))).toBe("pdf");
    expect(canvasTabKind(fileTabId("img/chart.png"))).toBe("image");
    expect(canvasTabKind(fileTabId("img/logo.svg"))).toBe("image");
    expect(canvasTabKind(fileTabId("site/index.html"))).toBe("html");
    expect(canvasTabKind(fileTabId("notes.md"))).toBe("markdown");
    expect(canvasTabKind(fileTabId("data.csv"))).toBe("table");
    expect(canvasTabKind(fileTabId("main.py"))).toBe("code");
    expect(canvasTabKind(fileTabId("blob.bin"))).toBe("file");
  });

  it("names builders, notes and apps by their prefix", () => {
    expect(canvasTabKind("skill:0b5c3f3e-6a49-4a0b-9d38-2f0f5a1f0c11")).toBe("skill");
    expect(canvasTabKind("agent:0b5c3f3e-6a49-4a0b-9d38-2f0f5a1f0c11")).toBe("agent");
    expect(canvasTabKind("note:0b5c3f3e-6a49-4a0b-9d38-2f0f5a1f0c11")).toBe("note");
    expect(canvasTabKind("app:card-1")).toBe("app");
  });

  it("names an artifact by its kind, and an unknown one as an artifact", () => {
    const id = "6f3c1b70-1d6e-4f55-b0c4-0c5a8f4bb0a2";
    expect(canvasTabKind(id, "html")).toBe("html");
    expect(canvasTabKind(id, "svg")).toBe("image");
    expect(canvasTabKind(id, "markdown")).toBe("markdown");
    expect(canvasTabKind(id, "mermaid")).toBe("diagram");
    expect(canvasTabKind(id, "code")).toBe("code");
    expect(canvasTabKind(id, "csv")).toBe("table");
    expect(canvasTabKind(id)).toBe("artifact");
  });
});

describe("tabOverlapPx (CT-2)", () => {
  it("overlaps tighter as tabs are added, within bounds", () => {
    expect(tabOverlapPx(1)).toBe(0);
    const few = tabOverlapPx(3);
    const many = tabOverlapPx(12);
    expect(few).toBeGreaterThan(0);
    expect(many).toBeGreaterThan(few);
    expect(tabOverlapPx(40)).toBe(tabOverlapPx(20));
  });
});

describe("hiddenTabCount (CT-2)", () => {
  const strip = { left: 100, right: 400 };
  it("counts cards not fully inside the strip", () => {
    const cards = [
      { left: 80, right: 160 },
      { left: 150, right: 250 },
      { left: 240, right: 399 },
      { left: 390, right: 480 },
      { left: 470, right: 560 },
    ];
    expect(hiddenTabCount(strip, cards)).toBe(3);
  });
  it("is 0 when everything fits (or nothing has a size yet)", () => {
    expect(hiddenTabCount(strip, [{ left: 100, right: 200 }])).toBe(0);
    expect(hiddenTabCount({ left: 0, right: 0 }, [{ left: 0, right: 0 }])).toBe(0);
  });
});

describe("tabsRightOf (CT-6)", () => {
  it("lists the tabs after the given one", () => {
    expect(tabsRightOf(["a", "b", "c", "d"], "b")).toEqual(["c", "d"]);
    expect(tabsRightOf(["a", "b"], "b")).toEqual([]);
    expect(tabsRightOf(["a"], "x")).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import {
  FIRST_VISIT,
  MIN_SECTION_PX,
  dragDivider,
  firstVisitLayout,
  headerAfterKey,
  readLayout,
  resetDivider,
  sectionOrder,
  shareOf,
  shownOpen,
  withSection,
  type SectionId,
} from "./workspace-rail-sections";

describe("Workspace Rail sections (KOBE-1129)", () => {
  it("orders Projects, Shared Folders, My Files, one section per app as placed, then Agent Notes (WR-1, WR-4)", () => {
    expect(sectionOrder(["b", "a"], { memory: true })).toEqual([
      "projects",
      "shared-folders",
      "my-files",
      "app:b",
      "app:a",
      "memory",
    ]);
    // Agent Notes hidden when both memory switches are off; no app sections without apps.
    expect(sectionOrder([], { memory: false })).toEqual(["projects", "shared-folders", "my-files"]);
  });

  it("opens Projects and My Files on a first visit (WR-3)", () => {
    expect(firstVisitLayout({}, ["x"])).toEqual(FIRST_VISIT);
    expect(firstVisitLayout({ tab: "files", picker: "x" }, ["x"])).toEqual(FIRST_VISIT);
  });

  it("migrates a last tab of Apps to that picker's section open (WR-3)", () => {
    expect(firstVisitLayout({ tab: "apps", picker: "y" }, ["x", "y"]).open).toEqual([
      "projects",
      "my-files",
      "app:y",
    ]);
    // Never chose: the first app, as the Apps tab opened on it.
    expect(firstVisitLayout({ tab: "apps" }, ["x", "y"]).open).toContain("app:x");
    // A remembered None, or a picker no longer placed with none left: no app open.
    expect(firstVisitLayout({ tab: "apps", picker: null }, ["x"])).toEqual(FIRST_VISIT);
    expect(firstVisitLayout({ tab: "apps", picker: "gone" }, []).open).toEqual(FIRST_VISIT.open);
  });

  it("reads only known ids and shares in bounds", () => {
    expect(readLayout(null)).toBeNull();
    expect(readLayout({ open: "projects", sizes: {} })).toBeNull();
    expect(
      readLayout({
        open: ["projects", "threads", "projects", "app:z"],
        sizes: { projects: 2, memory: 0, "app:z": 1000, bogus: 1 },
      }),
    ).toEqual({ open: ["projects", "app:z"], sizes: { projects: 2 } });
  });

  it("keeps several sections open on desktop and one at a time on a phone (WR-2, WR-10)", () => {
    const both = withSection(FIRST_VISIT, "memory", true);
    expect(both.open).toEqual(["projects", "my-files", "memory"]);
    expect(withSection(both, "projects", false).open).toEqual(["my-files", "memory"]);
    expect(withSection(both, "app:a", true, { single: true }).open).toEqual(["app:a"]);
    const order: SectionId[] = ["projects", "my-files", "memory"];
    expect(shownOpen(both, order)).toEqual(order);
    expect(shownOpen(both, order, { single: true })).toEqual(["projects"]);
    // An id no longer on screen stays stored but is not shown.
    expect(shownOpen(withSection(both, "app:gone", true), order)).toEqual(order);
  });

  it("drags a divider between two open sections, keeping their total weight (WR-2)", () => {
    const next = dragDivider(FIRST_VISIT, "projects", "my-files", { above: 200, below: 200 }, 100);
    expect(shareOf(next, "projects")).toBe(1.5);
    expect(shareOf(next, "my-files")).toBe(0.5);
    // Never below the minimum height.
    const squeezed = dragDivider(
      FIRST_VISIT,
      "projects",
      "my-files",
      { above: 200, below: 200 },
      10_000,
    );
    expect(shareOf(squeezed, "my-files")).toBeCloseTo((2 * MIN_SECTION_PX) / 400, 3);
    expect(resetDivider(next, "projects", "my-files").sizes).toEqual({});
  });

  it("moves between headers with the WAI-ARIA accordion keys (WR-7)", () => {
    const order: SectionId[] = ["projects", "my-files", "memory", "app:a"];
    expect(headerAfterKey(order, "projects", "ArrowDown")).toBe("my-files");
    expect(headerAfterKey(order, "app:a", "ArrowDown")).toBe("projects");
    expect(headerAfterKey(order, "projects", "ArrowUp")).toBe("app:a");
    expect(headerAfterKey(order, "memory", "Home")).toBe("projects");
    expect(headerAfterKey(order, "memory", "End")).toBe("app:a");
    expect(headerAfterKey(order, "memory", "Enter")).toBeUndefined();
  });
});

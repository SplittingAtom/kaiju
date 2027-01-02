import { describe, expect, it } from "vitest";
import {
  FIRST_VISIT,
  MIN_SECTION_PX,
  dragDivider,
  firstVisitLayout,
  growOf,
  headerAfterKey,
  readLayout,
  resetDivider,
  sectionOrder,
  shownOpen,
  withSection,
  type RailLayout,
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

  const at = (...px: number[]) =>
    (["projects", "my-files", "memory"] as const)
      .slice(0, px.length)
      .map((id, i) => ({ id, px: px[i] ?? 0 }));
  /** The heights the style sheet gives those shares in a rail of `total` px. */
  const laidOut = (layout: RailLayout, total: number, ids: readonly SectionId[]) =>
    ids.map((id) => Math.round((growOf(layout, ids, id) * total) / ids.length));

  it("moves a divider by what the pointer moved, never below the minimum (WR-2, KOBE-1222)", () => {
    const two = ["projects", "my-files"] as const;
    const next = dragDivider(FIRST_VISIT, "projects", at(400, 400), 100);
    expect(laidOut(next, 800, two)).toEqual([500, 300]);
    const squeezed = dragDivider(FIRST_VISIT, "projects", at(400, 400), 10_000);
    expect(laidOut(squeezed, 800, two)).toEqual([800 - MIN_SECTION_PX, MIN_SECTION_PX]);
    // And back again, by as much.
    const back = dragDivider(squeezed, "projects", at(800 - MIN_SECTION_PX, MIN_SECTION_PX), -50);
    expect(laidOut(back, 800, two)).toEqual([750 - MIN_SECTION_PX, MIN_SECTION_PX + 50]);
  });

  it("the next sections give way once the one beside the divider is at its minimum (KOBE-1222)", () => {
    const three = ["projects", "my-files", "memory"] as const;
    const down = dragDivider(FIRST_VISIT, "projects", at(300, 100, 400), 112, 88);
    expect(laidOut(down, 800, three)).toEqual([412, 88, 300]);
    const up = dragDivider(FIRST_VISIT, "my-files", at(300, 100, 400), -112, 88);
    expect(laidOut(up, 800, three)).toEqual([200, 88, 512]);
  });

  it("open sections always fill the rail, whatever shares are stored (KOBE-1222)", () => {
    const small: RailLayout = { open: ["my-files"], sizes: { projects: 1.6, "my-files": 0.4 } };
    expect(growOf(small, ["my-files"], "my-files")).toBe(1);
    const both = ["projects", "my-files"] as const;
    const tiny: RailLayout = { open: both, sizes: { projects: 0.05, "my-files": 0.15 } };
    expect(growOf(tiny, both, "projects")).toBeCloseTo(0.5);
    expect(growOf(tiny, both, "my-files")).toBeCloseTo(1.5);
  });

  it("a double-click gives the two beside the divider the same, the others keep theirs (WR-2)", () => {
    const layout: RailLayout = {
      open: ["projects", "my-files", "memory"],
      sizes: { projects: 1.6, "my-files": 0.4, memory: 2 },
    };
    expect(resetDivider(layout, "projects", "my-files").sizes).toEqual({
      projects: 1,
      "my-files": 1,
      memory: 2,
    });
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

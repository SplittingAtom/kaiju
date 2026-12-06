import { describe, expect, it } from "vitest";
import {
  bandFor,
  bandFromMatches,
  BAND_QUERIES,
  BREAKPOINTS,
  layoutAt,
  maxRailWidth,
  RAIL_PX,
  SHELL_SPACING_PX,
} from "./layout";

const open = { railCollapsed: false, artifactOpen: true, artifactWidth: null } as const;

describe("bands (CE7)", () => {
  it("maps window widths to the four rows of the table", () => {
    expect(bandFor(1280)).toBe("wide");
    expect(bandFor(1100)).toBe("wide");
    expect(bandFor(1099)).toBe("medium");
    expect(bandFor(960)).toBe("medium");
    expect(bandFor(820)).toBe("medium");
    expect(bandFor(819)).toBe("overlay");
    expect(bandFor(800)).toBe("overlay");
    expect(bandFor(768)).toBe("overlay");
    expect(bandFor(767)).toBe("single");
    expect(bandFor(390)).toBe("single");
  });

  it("reads the same band from the media queries", () => {
    const at = (w: number) =>
      bandFromMatches({
        wide: w >= BREAKPOINTS.wide,
        medium: w >= BREAKPOINTS.medium,
        overlay: w >= BREAKPOINTS.overlay,
      });
    for (const w of [1280, 1100, 960, 820, 800, 768, 390]) expect(at(w)).toBe(bandFor(w));
    expect(BAND_QUERIES.wide).toBe("(width >= 1100px)");
    expect(BAND_QUERIES.medium).toBe("(width >= 820px)");
    expect(BAND_QUERIES.overlay).toBe("(width >= 768px)");
  });
});

describe("yield order and floors (CE7)", () => {
  it("the columns are cards: a 16 px page gutter each side and a 16 px gap between (KOBE-554)", () => {
    expect(SHELL_SPACING_PX).toEqual({ gutter: 16, gap: 16 });
    // 1,280 − 2 × 16 gutter − 280 rail − 2 × 16 gaps = 936 for the artifact column and conversation.
    const l = layoutAt({ ...open, width: 1280 });
    expect(l.rail + l.artifact + l.conversation).toBe(1280 - 2 * 16 - 2 * 16);
  });

  it("1280: rail 280, artifact half of the rest, conversation the other half", () => {
    const l = layoutAt({ ...open, width: 1280 });
    expect(l).toMatchObject({ band: "wide", rail: 280, artifactMode: "column" });
    expect(l.artifact).toBe(468);
    expect(l.conversation).toBe(468);
  });

  it("1280: a dragged width is honoured while it fits, clamped to the conversation's floor", () => {
    expect(layoutAt({ ...open, width: 1280, artifactWidth: 450 }).artifact).toBe(450);
    expect(layoutAt({ ...open, width: 1280, artifactWidth: 900 })).toMatchObject({
      artifact: 536,
      conversation: 400,
    });
  });

  it("960: the rail yields first (48 px), then the artifact column shrinks toward 360", () => {
    const l = layoutAt({ ...open, width: 960, artifactWidth: 700 });
    expect(l).toMatchObject({ band: "medium", rail: RAIL_PX.collapsed, artifactMode: "column" });
    expect(l.artifact).toBe(448);
    expect(l.conversation).toBe(400);
    // At the band's lower edge the gutters and gaps leave less than both floors: the
    // conversation keeps its 400 px and the column yields (KOBE-554).
    expect(layoutAt({ ...open, width: 820 })).toMatchObject({ artifact: 308, conversation: 400 });
    expect(layoutAt({ ...open, width: 872 })).toMatchObject({ artifact: 360, conversation: 400 });
  });

  it("800: the artifact column overlays the conversation, which keeps the whole width", () => {
    const l = layoutAt({ ...open, width: 800 });
    expect(l).toMatchObject({ band: "overlay", rail: 48, artifactMode: "overlay" });
    expect(l.conversation).toBe(704);
  });

  it("390: one column; the rail is a drawer and the artifact a full-screen sheet", () => {
    const l = layoutAt({ ...open, width: 390 });
    expect(l).toMatchObject({ band: "single", rail: 0, artifactMode: "sheet", conversation: 358 });
  });

  it("the conversation never measures under 400 px from 768 px up", () => {
    for (let width = BREAKPOINTS.overlay; width <= 2000; width += 1) {
      for (const artifactWidth of [null, 360, 600, 1200]) {
        for (const railCollapsed of [false, true]) {
          const l = layoutAt({ width, railCollapsed, artifactOpen: true, artifactWidth });
          expect(
            l.conversation,
            `${width} ${artifactWidth} ${railCollapsed}`,
          ).toBeGreaterThanOrEqual(400);
          if (l.artifactMode === "column") {
            expect(l.artifact).toBeGreaterThanOrEqual(width >= 872 ? 360 : 308);
          }
        }
      }
    }
  });

  it("manual choices hold only while they fit and come back when the window grows (ac-2)", () => {
    const chosen = { railCollapsed: false, artifactOpen: true, artifactWidth: 640 } as const;
    expect(layoutAt({ ...chosen, width: 1400 })).toMatchObject({ rail: 280, artifact: 640 });
    expect(layoutAt({ ...chosen, width: 960 })).toMatchObject({ rail: 48, artifact: 448 });
    expect(layoutAt({ ...chosen, width: 1400 })).toMatchObject({ rail: 280, artifact: 640 });
    const collapsed = { ...chosen, railCollapsed: true };
    expect(layoutAt({ ...collapsed, width: 1400 }).rail).toBe(48);
  });

  it("no artifact open: the conversation takes everything right of the rail", () => {
    const none = { railCollapsed: false, artifactOpen: false, artifactWidth: null } as const;
    expect(layoutAt({ ...none, width: 1280 })).toMatchObject({
      artifactMode: "none",
      artifact: 0,
      conversation: 952,
    });
    expect(layoutAt({ ...none, width: 960 })).toMatchObject({ rail: 48, conversation: 864 });
  });
});

describe("the rail's dragged width (KOBE-305)", () => {
  it("is bounded by its own limits and by the floors of the columns right of it", () => {
    expect(RAIL_PX).toMatchObject({ expanded: 280, min: 200, max: 560 });
    expect(maxRailWidth(2000, false)).toBe(560);
    expect(maxRailWidth(1280, true)).toBe(520); // 1,280 − 400 − 360
    expect(maxRailWidth(1100, true)).toBe(340);
    expect(maxRailWidth(800, false)).toBe(400);
    expect(maxRailWidth(500, true)).toBe(200); // never under the minimum
  });

  it("is honoured on wide windows while it fits, and the floors hold beside it", () => {
    const wide = { railCollapsed: false, artifactOpen: false, artifactWidth: null } as const;
    expect(layoutAt({ ...wide, width: 1280, railWidth: 400 })).toMatchObject({
      rail: 400,
      conversation: 832,
    });
    // With the artifact column open both floors come first: 1,100 − 64 (gutters, gaps) − 760 = 276.
    expect(layoutAt({ ...wide, artifactOpen: true, width: 1100, railWidth: 480 })).toMatchObject({
      rail: 276,
      artifact: 360,
      conversation: 400,
    });
    // Collapsed (Mod+B) and narrower bands ignore it; it comes back when the rail expands.
    expect(layoutAt({ ...wide, railCollapsed: true, width: 1280, railWidth: 400 }).rail).toBe(48);
    expect(layoutAt({ ...wide, width: 960, railWidth: 400 }).rail).toBe(48);
    expect(layoutAt({ ...wide, width: 390, railWidth: 400 }).rail).toBe(0);
  });

  it("keeps the conversation at 400 px and the artifact column at 360 px at every wide width", () => {
    for (let width = BREAKPOINTS.wide; width <= 2000; width += 7) {
      for (const railWidth of [RAIL_PX.min, 280, 420, RAIL_PX.max]) {
        for (const artifactWidth of [null, 360, 900]) {
          const l = layoutAt({
            width,
            railCollapsed: false,
            artifactOpen: true,
            artifactWidth,
            railWidth,
          });
          expect(l.conversation, `${width} ${railWidth}`).toBeGreaterThanOrEqual(400);
          expect(l.artifact, `${width} ${railWidth}`).toBeGreaterThanOrEqual(360);
          expect(l.rail + l.artifact + l.conversation).toBe(width - 64);
        }
      }
    }
  });
});

describe("collapsed columns (KOBE-913)", () => {
  it("conversation collapsed: the artifact column takes the width beside the rail", () => {
    expect(layoutAt({ ...open, width: 1280, conversationCollapsed: true })).toMatchObject({
      artifactMode: "column",
      rail: 280,
      artifact: 888,
      conversation: 48,
    });
    // The whole width when the rail is collapsed too.
    expect(
      layoutAt({ ...open, railCollapsed: true, width: 1280, conversationCollapsed: true }),
    ).toMatchObject({ rail: 48, artifact: 1120, conversation: 48 });
    expect(layoutAt({ ...open, width: 960, conversationCollapsed: true })).toMatchObject({
      rail: 48,
      artifact: 800,
      conversation: 48,
    });
  });

  it("artifact collapsed: a strip beside the rail, the conversation takes the rest", () => {
    expect(layoutAt({ ...open, width: 1280, artifactCollapsed: true })).toMatchObject({
      rail: 280,
      artifact: 48,
      conversation: 888,
    });
  });

  it("a collapsed column frees room for a dragged rail", () => {
    expect(maxRailWidth(1216, true)).toBe(456); // 1,216 − 400 − 360
    expect(maxRailWidth(1216, true, "conversation")).toBe(560); // 1,216 − 360 − 48, capped
    expect(maxRailWidth(1000, true, "artifact")).toBe(552); // 1,000 − 400 − 48
    expect(
      layoutAt({ ...open, width: 1280, railWidth: 520, artifactCollapsed: true }),
    ).toMatchObject({ rail: 520, artifact: 48, conversation: 648 });
  });

  it("changes nothing where the artifact column is not a column", () => {
    for (const width of [800, 390]) {
      expect(layoutAt({ ...open, width, conversationCollapsed: true })).toEqual(
        layoutAt({ ...open, width }),
      );
    }
    const none = { ...open, artifactOpen: false } as const;
    expect(layoutAt({ ...none, width: 1280, conversationCollapsed: true })).toEqual(
      layoutAt({ ...none, width: 1280 }),
    );
  });
});

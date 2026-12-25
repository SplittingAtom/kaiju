import { describe, expect, it } from "vitest";
import { TOAST_EDGE_PX, TOAST_GAP_PX, TOAST_MAX_WIDTH_PX, toastPlacement } from "./toast-placement";

/** KOBE-1115 TS-2: above the composer in the conversation column; top centre on a phone. */
describe("toastPlacement", () => {
  it("a phone gets the top centre, whatever the column", () => {
    expect(
      toastPlacement({
        phone: true,
        viewportHeight: 700,
        column: { left: 0, width: 390 },
        composerTop: 600,
      }),
    ).toEqual({ position: "top-center", offset: TOAST_GAP_PX });
  });

  it("a desktop centres on the column, just above the composer, never wider than the column", () => {
    expect(
      toastPlacement({
        phone: false,
        viewportHeight: 800,
        column: { left: 300, width: 600 },
        composerTop: 650,
      }),
    ).toEqual({
      position: "bottom-center",
      centerX: 600,
      width: TOAST_MAX_WIDTH_PX,
      offset: 800 - 650 + TOAST_GAP_PX,
    });
    expect(
      toastPlacement({
        phone: false,
        viewportHeight: 800,
        column: { left: 300, width: 360 },
        composerTop: 650,
      }).width,
    ).toBe(328);
  });

  it("no composer: the column's bottom edge; no column: the window's bottom centre", () => {
    expect(
      toastPlacement({
        phone: false,
        viewportHeight: 800,
        column: { left: 0, width: 800 },
        composerTop: null,
      }).offset,
    ).toBe(TOAST_EDGE_PX);
    expect(
      toastPlacement({ phone: false, viewportHeight: 800, column: null, composerTop: null }),
    ).toEqual({ position: "bottom-center", offset: TOAST_EDGE_PX });
  });
});

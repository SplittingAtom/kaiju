import { describe, expect, it } from "vitest";
import {
  dropOpensSplit,
  ONLY_STACKED,
  splitBlocker,
  splitViewAt,
  withArrangement,
  withShare,
  type SplitPlace,
} from "./split-layout";

/** KOBE-917 (SC-B): how two conversation panes share the column. */
const place = (over: Partial<SplitPlace> = {}): SplitPlace => ({
  band: "wide",
  wideWindow: true,
  artifactShown: false,
  artifactCollapsed: false,
  ...over,
});

describe("splitViewAt (SC-2, SC-3, SC-6)", () => {
  it("is stacked while the artifact column is open, with no switch", () => {
    expect(splitViewAt({}, place({ artifactShown: true }))).toEqual({
      kind: "split",
      band: "wide",
      arrangement: "stacked",
      canSwitch: false,
      share: 0.5,
    });
    // A stored side-by-side choice waits for the column to close or collapse.
    const stored = { wide: { arrangement: "side_by_side" as const } };
    expect(splitViewAt(stored, place({ artifactShown: true }))).toMatchObject({
      arrangement: "stacked",
    });
  });

  it("starts side by side with the column closed or collapsed at 1280 px and up, else stacked", () => {
    expect(splitViewAt({}, place())).toMatchObject({
      arrangement: "side_by_side",
      canSwitch: true,
    });
    expect(splitViewAt({}, place({ artifactShown: true, artifactCollapsed: true }))).toMatchObject({
      arrangement: "side_by_side",
      canSwitch: true,
    });
    expect(splitViewAt({}, place({ wideWindow: false }))).toMatchObject({
      arrangement: "stacked",
      canSwitch: true,
    });
    expect(splitViewAt({}, place({ band: "medium", wideWindow: false }))).toMatchObject({
      band: "medium",
      arrangement: "stacked",
      canSwitch: true,
    });
  });

  it("follows the member's choice and divider per band", () => {
    const stored = {
      wide: { arrangement: "stacked" as const, stacked: 0.3 },
      medium: { arrangement: "side_by_side" as const, side: 0.7 },
    };
    expect(splitViewAt(stored, place())).toMatchObject({ arrangement: "stacked", share: 0.3 });
    expect(splitViewAt(stored, place({ band: "medium", wideWindow: false }))).toMatchObject({
      arrangement: "side_by_side",
      share: 0.7,
    });
  });

  it("is a switcher below 820 px", () => {
    expect(splitViewAt({}, place({ band: "overlay", wideWindow: false }))).toEqual({
      kind: "switcher",
    });
    expect(splitViewAt({}, place({ band: "single", wideWindow: false }))).toEqual({
      kind: "switcher",
    });
  });

  it("says why the arrangement can't switch", () => {
    expect(splitBlocker(splitViewAt({}, place({ artifactShown: true })))).toBe(ONLY_STACKED);
    expect(splitBlocker(splitViewAt({}, place()))).toBeNull();
    expect(splitBlocker({ kind: "switcher" })).not.toBeNull();
  });
});

describe("stored changes", () => {
  it("sets the arrangement or a divider in one band, keeping the rest", () => {
    const stored = { medium: { stacked: 0.4 } };
    expect(withArrangement(stored, "wide", "stacked")).toEqual({
      medium: { stacked: 0.4 },
      wide: { arrangement: "stacked" },
    });
    expect(withShare(stored, "medium", "side_by_side", 0.9)).toEqual({
      medium: { stacked: 0.4, side: 0.8 },
    });
    expect(withShare(stored, "medium", "stacked", 0.123456)).toEqual({ medium: { stacked: 0.2 } });
    expect(withShare({}, "wide", "stacked", 0.4444)).toEqual({ wide: { stacked: 0.444 } });
  });
});

describe("dropping a thread on the column", () => {
  const rect = { left: 0, top: 0, width: 600, height: 1000 };
  it("opens it in split on the lower half (stacked) or the right half (side by side)", () => {
    expect(dropOpensSplit(rect, { x: 100, y: 700 }, "stacked")).toBe(true);
    expect(dropOpensSplit(rect, { x: 500, y: 200 }, "stacked")).toBe(false);
    expect(dropOpensSplit(rect, { x: 500, y: 200 }, "side_by_side")).toBe(true);
    expect(dropOpensSplit(rect, { x: 100, y: 900 }, "side_by_side")).toBe(false);
  });
});

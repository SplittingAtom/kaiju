import { describe, expect, it } from "vitest";
import {
  collapseBlocker,
  collapsedOnScreen,
  columnBandOf,
  withCollapsed,
  COLLAPSED_COLUMN_PX,
} from "./columns";
import { RAIL_PX } from "./layout";

/** KOBE-913: the collapsed artifact and conversation columns, per window band. */
describe("columnBandOf", () => {
  it("is the band only where the two sit side by side (820 px and up)", () => {
    expect(columnBandOf("wide")).toBe("wide");
    expect(columnBandOf("medium")).toBe("medium");
    expect(columnBandOf("overlay")).toBeNull();
    expect(columnBandOf("single")).toBeNull();
  });
});

describe("collapsedOnScreen", () => {
  const stored = { wide: { conversation: true }, medium: { artifact: true } };

  it("applies the band's own choice", () => {
    expect(collapsedOnScreen(stored, { band: "wide", artifactShown: true })).toEqual({
      artifact: false,
      conversation: true,
    });
    expect(collapsedOnScreen(stored, { band: "medium", artifactShown: true })).toEqual({
      artifact: true,
      conversation: false,
    });
  });

  it("collapses nothing with no artifact column on screen (nothing would be left)", () => {
    expect(collapsedOnScreen(stored, { band: "wide", artifactShown: false })).toEqual({
      artifact: false,
      conversation: false,
    });
  });

  it("changes nothing below 820 px, where the column is a sheet or the drawer layout", () => {
    for (const band of ["overlay", "single"] as const) {
      expect(collapsedOnScreen(stored, { band, artifactShown: true })).toEqual({
        artifact: false,
        conversation: false,
      });
    }
  });

  it("never shows both collapsed, even from a stored value that says so", () => {
    const both = { wide: { artifact: true, conversation: true } };
    expect(collapsedOnScreen(both, { band: "wide", artifactShown: true })).toEqual({
      artifact: false,
      conversation: true,
    });
  });

  it("is expanded by default", () => {
    expect(collapsedOnScreen({}, { band: "wide", artifactShown: true })).toEqual({
      artifact: false,
      conversation: false,
    });
  });
});

describe("withCollapsed", () => {
  it("sets the band's column and leaves the other band alone (a new value)", () => {
    const stored = { medium: { artifact: true } };
    const next = withCollapsed(stored, "wide", "conversation", true);
    expect(next).toEqual({
      wide: { artifact: false, conversation: true },
      medium: { artifact: true },
    });
    expect(stored).toEqual({ medium: { artifact: true } });
  });

  it("collapsing one expands the other", () => {
    const stored = { wide: { artifact: true, conversation: false } };
    expect(withCollapsed(stored, "wide", "conversation", true).wide).toEqual({
      artifact: false,
      conversation: true,
    });
    expect(withCollapsed(stored, "wide", "artifact", false).wide).toEqual({
      artifact: false,
      conversation: false,
    });
  });
});

describe("collapseBlocker", () => {
  it("says why a column can't collapse here", () => {
    expect(collapseBlocker({ band: "wide", artifactShown: true })).toBeNull();
    expect(collapseBlocker({ band: "wide", artifactShown: false })).toMatch(/artifact column/);
    expect(collapseBlocker({ band: "overlay", artifactShown: true })).toMatch(/820/);
  });
});

it("a collapsed column is a strip as wide as the collapsed rail", () => {
  expect(COLLAPSED_COLUMN_PX).toBe(RAIL_PX.collapsed);
});

import { describe, expect, it } from "vitest";
import {
  collapseBlocker,
  collapsedOnScreen,
  columnBandOf,
  paneCollapseBlocker,
  panesCollapsed,
  withCollapsed,
  withoutPane,
  withPaneCollapsed,
  withSecondShown,
  COLLAPSED_COLUMN_PX,
  ONE_PANE_OPEN,
  TOO_NARROW,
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

/** KOBE-918 (split conversations SC-C): each of two panes collapses to a strip on the right. */
describe("panesCollapsed", () => {
  const split = { band: "wide", artifactShown: true } as const;

  it("is the stored pane, with or without an artifact column (SC-4)", () => {
    const stored = { wide: { pane: "secondary" as const } };
    expect(panesCollapsed(stored, split)).toEqual({ primary: false, secondary: true });
    expect(panesCollapsed(stored, { ...split, artifactShown: false })).toEqual({
      primary: false,
      secondary: true,
    });
  });

  it("is both while the column is collapsed, which needs an artifact column (SC-5)", () => {
    const stored = { wide: { conversation: true, pane: "primary" as const } };
    expect(panesCollapsed(stored, split)).toEqual({ primary: true, secondary: true });
    expect(panesCollapsed(stored, { ...split, artifactShown: false })).toEqual({
      primary: true,
      secondary: false,
    });
  });

  it("is neither below 820 px (one pane on screen and a switch)", () => {
    const stored = { medium: { pane: "primary" as const } };
    expect(panesCollapsed(stored, { band: "overlay", artifactShown: true })).toEqual({
      primary: false,
      secondary: false,
    });
  });
});

describe("withPaneCollapsed", () => {
  it("collapses one pane; the other stays open (a new value)", () => {
    const stored = { wide: { artifact: true } };
    expect(withPaneCollapsed(stored, "wide", "primary", true, true)).toEqual({
      wide: { artifact: true, conversation: false, pane: "primary" },
    });
    expect(stored).toEqual({ wide: { artifact: true } });
  });

  it("collapsing the other too collapses the column and expands the artifact column", () => {
    const one = { wide: { artifact: true, pane: "primary" as const } };
    const both = withPaneCollapsed(one, "wide", "secondary", true, true);
    expect(collapsedOnScreen(both, { band: "wide", artifactShown: true })).toEqual({
      artifact: false,
      conversation: true,
    });
    expect(panesCollapsed(both, { band: "wide", artifactShown: true })).toEqual({
      primary: true,
      secondary: true,
    });
  });

  it("refuses the second collapse without an artifact column (nothing would be left)", () => {
    const one = { wide: { pane: "primary" as const } };
    expect(withPaneCollapsed(one, "wide", "secondary", true, false)).toBe(one);
  });

  it("expanding a pane from both collapsed leaves the other collapsed", () => {
    const both = { wide: { conversation: true, pane: "primary" as const } };
    const next = withPaneCollapsed(both, "wide", "primary", false, true);
    expect(panesCollapsed(next, { band: "wide", artifactShown: true })).toEqual({
      primary: false,
      secondary: true,
    });
  });

  it("expanding the collapsed pane opens both", () => {
    const one = { wide: { pane: "secondary" as const } };
    const next = withPaneCollapsed(one, "wide", "secondary", false, true);
    expect(panesCollapsed(next, { band: "wide", artifactShown: true })).toEqual({
      primary: false,
      secondary: false,
    });
  });
});

describe("paneCollapseBlocker", () => {
  it("needs an artifact column only to collapse the second of two panes", () => {
    const one = { wide: { pane: "primary" as const } };
    expect(paneCollapseBlocker({}, { band: "wide", artifactShown: false }, "primary")).toBeNull();
    expect(paneCollapseBlocker(one, { band: "wide", artifactShown: true }, "secondary")).toBeNull();
    expect(paneCollapseBlocker(one, { band: "wide", artifactShown: false }, "secondary")).toBe(
      ONE_PANE_OPEN,
    );
    expect(paneCollapseBlocker({}, { band: "overlay", artifactShown: true }, "primary")).toBe(
      TOO_NARROW,
    );
  });
});

describe("the artifact column and the panes (KOBE-918)", () => {
  it("collapsing the artifact column while both panes are collapsed opens the focused pane", () => {
    const both = { wide: { conversation: true, pane: "primary" as const } };
    const next = withCollapsed(both, "wide", "artifact", true, "primary");
    const place = { band: "wide", artifactShown: true } as const;
    expect(collapsedOnScreen(next, place)).toEqual({ artifact: true, conversation: false });
    expect(panesCollapsed(next, place)).toEqual({ primary: false, secondary: true });
  });

  it("collapsing the artifact column keeps one collapsed pane collapsed", () => {
    const one = { wide: { pane: "secondary" as const } };
    const next = withCollapsed(one, "wide", "artifact", true, "primary");
    const place = { band: "wide", artifactShown: true } as const;
    expect(collapsedOnScreen(next, place)).toEqual({ artifact: true, conversation: false });
    expect(panesCollapsed(next, place)).toEqual({ primary: false, secondary: true });
  });

  it("expanding the whole column opens both panes", () => {
    const both = { wide: { conversation: true, pane: "primary" as const } };
    const next = withCollapsed(both, "wide", "conversation", false, "primary");
    expect(panesCollapsed(next, { band: "wide", artifactShown: true })).toEqual({
      primary: false,
      secondary: false,
    });
  });

  it("a pane opened in split shows: the column expands, the first pane stays a strip", () => {
    const collapsed = { wide: { conversation: true } };
    const next = withSecondShown(collapsed, "wide");
    expect(panesCollapsed(next, { band: "wide", artifactShown: true })).toEqual({
      primary: true,
      secondary: false,
    });
    expect(withSecondShown({ wide: { pane: "secondary" as const } }, "wide").wide?.pane).toBe(
      undefined,
    );
    // A pane left from an earlier split never collapses the next one unasked.
    expect(withSecondShown({ wide: { pane: "primary" as const } }, "wide").wide?.pane).toBe(
      undefined,
    );
    expect(withoutPane({ wide: { pane: "secondary" as const } }, "wide").wide?.pane).toBe(
      undefined,
    );
  });
});

import { describe, expect, it } from "vitest";
import {
  ARTIFACT_WIDTH_BOUNDS,
  RAIL_WIDTH_BOUNDS,
  SEEN_RELEASE_NOTES_MAX,
  SPLIT_SHARE_BOUNDS,
  readUiPreferences,
  THREADS_SHARE_BOUNDS,
  UI_PREFERENCES_MAX_BODY,
  uiPreferencesResponseSchema,
  uiPreferencesSchema,
  WORKBENCH_EDITOR_WIDTH_BOUNDS,
} from "./ui-preferences.js";

/** KOBE-202 (CE8): the layout preferences a user stores. */
describe("uiPreferencesSchema", () => {
  it("accepts each key on its own, and none", () => {
    expect(uiPreferencesSchema.parse({})).toEqual({});
    expect(uiPreferencesSchema.parse({ rail_collapsed: true })).toEqual({ rail_collapsed: true });
    expect(uiPreferencesSchema.parse({ threads_share: 0.45 })).toEqual({ threads_share: 0.45 });
    expect(uiPreferencesSchema.parse({ artifact_width: 720 })).toEqual({ artifact_width: 720 });
    expect(uiPreferencesSchema.parse({ artifact_width: null })).toEqual({ artifact_width: null });
    expect(uiPreferencesSchema.parse({ detail_expanded: true })).toEqual({ detail_expanded: true });
    expect(uiPreferencesSchema.parse({ rail_width: 360 })).toEqual({ rail_width: 360 });
    expect(uiPreferencesSchema.parse({ rail_width: null })).toEqual({ rail_width: null });
    for (const panels of ["both", "threads", "files"] as const) {
      expect(uiPreferencesSchema.parse({ rail_panels: panels })).toEqual({ rail_panels: panels });
    }
    // KOBE-448: the rail section's last tab.
    for (const tab of ["files", "apps"] as const) {
      expect(uiPreferencesSchema.parse({ rail_tab: tab })).toEqual({ rail_tab: tab });
    }
    // KOBE-459: the Workbench editor rail's dragged width.
    expect(uiPreferencesSchema.parse({ workbench_editor_width: 640 })).toEqual({
      workbench_editor_width: 640,
    });
    expect(uiPreferencesSchema.parse({ workbench_editor_width: null })).toEqual({
      workbench_editor_width: null,
    });
    // KOBE-460: the rail's picker app (its app id), or none.
    const picker = "a".repeat(64);
    expect(uiPreferencesSchema.parse({ rail_picker: picker })).toEqual({ rail_picker: picker });
    expect(uiPreferencesSchema.parse({ rail_picker: null })).toEqual({ rail_picker: null });
    // KOBE-489: open the agent's proposed edits automatically.
    expect(uiPreferencesSchema.parse({ auto_open_edits: true })).toEqual({ auto_open_edits: true });
    expect(uiPreferencesSchema.parse({ auto_open_edits: false })).toEqual({
      auto_open_edits: false,
    });
    // KOBE-806: the code editor's line-wrap toggle.
    expect(uiPreferencesSchema.parse({ editor_line_wrap: false })).toEqual({
      editor_line_wrap: false,
    });
    expect(readUiPreferences({ editor_line_wrap: "no" })).toEqual({});
    // KOBE-614: the Threads panel's workspace rail's dragged width.
    expect(uiPreferencesSchema.parse({ threads_file_rail_width: 420 })).toEqual({
      threads_file_rail_width: 420,
    });
    expect(uiPreferencesSchema.parse({ threads_file_rail_width: null })).toEqual({
      threads_file_rail_width: null,
    });
    expect(uiPreferencesSchema.safeParse({ threads_file_rail_width: 239 }).success).toBe(false);
    // KOBE-913: the collapsed artifact and conversation columns, per window band.
    const columns = {
      wide: { artifact: true, conversation: false },
      medium: { conversation: true },
    };
    expect(uiPreferencesSchema.parse({ collapsed_columns: columns })).toEqual({
      collapsed_columns: columns,
    });
    expect(uiPreferencesSchema.safeParse({ collapsed_columns: { overlay: {} } }).success).toBe(
      false,
    );
    expect(
      uiPreferencesSchema.safeParse({ collapsed_columns: { wide: { rail: true } } }).success,
    ).toBe(false);
    expect(readUiPreferences({ collapsed_columns: { wide: { artifact: "yes" } } })).toEqual({});
    // KOBE-918: the one split pane collapsed to its strip.
    expect(
      uiPreferencesSchema.parse({ collapsed_columns: { wide: { pane: "secondary" } } }),
    ).toEqual({ collapsed_columns: { wide: { pane: "secondary" } } });
    expect(
      uiPreferencesSchema.safeParse({ collapsed_columns: { wide: { pane: "third" } } }).success,
    ).toBe(false);
    // KOBE-917: split conversations' arrangement and divider positions, per window band.
    const split = {
      wide: { arrangement: "side_by_side", stacked: 0.4, side: 0.6 },
      medium: { arrangement: "stacked" },
    };
    expect(uiPreferencesSchema.parse({ split_panes: split })).toEqual({ split_panes: split });
    expect(uiPreferencesSchema.parse({ split_panes: { wide: { side: 0.12345 } } })).toEqual({
      split_panes: { wide: { side: SPLIT_SHARE_BOUNDS.min } },
    });
    expect(uiPreferencesSchema.safeParse({ split_panes: { overlay: {} } }).success).toBe(false);
    expect(
      uiPreferencesSchema.safeParse({ split_panes: { wide: { arrangement: "grid" } } }).success,
    ).toBe(false);
    expect(readUiPreferences({ split_panes: { wide: { side: "half" } } })).toEqual({});
  });

  it("keeps the console sparklines' range, 7 or 30 days (KOBE-978)", () => {
    expect(uiPreferencesSchema.parse({ console_trend_days: 30 })).toEqual({
      console_trend_days: 30,
    });
    for (const bad of [14, "7", 0, null]) {
      expect(uiPreferencesSchema.safeParse({ console_trend_days: bad }).success).toBe(false);
    }
    expect(readUiPreferences({ console_trend_days: 90, rail_collapsed: true })).toEqual({
      rail_collapsed: true,
    });
  });

  it("keeps the seen release notes' ids, at most SEEN_RELEASE_NOTES_MAX (KOBE-1010)", () => {
    const ids = ["2026-12-11-2100-whats-new-dialog", "2026-12-12-0438-attachment-suggestions"];
    expect(uiPreferencesSchema.parse({ seen_release_notes: ids })).toEqual({
      seen_release_notes: ids,
    });
    expect(uiPreferencesSchema.parse({ seen_release_notes: [] })).toEqual({
      seen_release_notes: [],
    });
    const many = Array.from(
      { length: SEEN_RELEASE_NOTES_MAX + 1 },
      (_, i) => `2026-12-11-n${String(i).padStart(3, "0")}`,
    );
    expect(uiPreferencesSchema.safeParse({ seen_release_notes: many.slice(1) }).success).toBe(true);
    expect(uiPreferencesSchema.safeParse({ seen_release_notes: many }).success).toBe(false);
    for (const bad of [["nope"], "2026-12-11-a", [ids[0], ids[0]], null]) {
      expect(uiPreferencesSchema.safeParse({ seen_release_notes: bad }).success).toBe(false);
    }
    expect(readUiPreferences({ seen_release_notes: ["nope"] })).toEqual({});
    // The longest list of the longest ids still fits the PUT body bound.
    const longest = many
      .slice(1)
      .map((_, i) => `2026-12-11-${String(i).padStart(3, "0")}${"x".repeat(77)}`);
    expect(uiPreferencesSchema.safeParse({ seen_release_notes: longest }).success).toBe(true);
    expect(JSON.stringify({ seen_release_notes: longest }).length).toBeLessThan(
      UI_PREFERENCES_MAX_BODY,
    );
  });

  it("keeps the last seen release note's id (KOBE-1000)", () => {
    const id = "2026-12-11-2100-whats-new-dialog";
    const both = { last_seen_release_member: id, last_seen_release_admin: id };
    expect(uiPreferencesSchema.parse(both)).toEqual(both);
    for (const bad of ["", "whats-new", "2026-12-11", "2026-12-11-Upper", 7, null]) {
      expect(uiPreferencesSchema.safeParse({ last_seen_release_member: bad }).success).toBe(false);
      expect(uiPreferencesSchema.safeParse({ last_seen_release_admin: bad }).success).toBe(false);
    }
    expect(uiPreferencesSchema.safeParse({ last_seen_release: id }).success).toBe(false);
    expect(readUiPreferences({ last_seen_release_member: "nope" })).toEqual({});
    expect(
      uiPreferencesResponseSchema.parse({
        preferences: {},
        account_created_at: "2026-12-01T10:00:00.000Z",
      }).account_created_at,
    ).toBe("2026-12-01T10:00:00.000Z");
  });

  it("refuses unknown keys (strict, not stripped)", () => {
    expect(uiPreferencesSchema.safeParse({ rail_collapsed: true, theme: "dark" }).success).toBe(
      false,
    );
  });

  it("clamps the threads share to the rail's bounds and rounds it", () => {
    expect(uiPreferencesSchema.parse({ threads_share: 0.95 }).threads_share).toBe(
      THREADS_SHARE_BOUNDS.max,
    );
    expect(uiPreferencesSchema.parse({ threads_share: 0 }).threads_share).toBe(
      THREADS_SHARE_BOUNDS.min,
    );
    expect(uiPreferencesSchema.parse({ threads_share: 0.333333 }).threads_share).toBe(0.333);
  });

  it.each([
    { threads_share: 1.01 },
    { threads_share: -0.1 },
    { threads_share: Number.NaN },
    { artifact_width: ARTIFACT_WIDTH_BOUNDS.min - 1 },
    { rail_width: RAIL_WIDTH_BOUNDS.min - 1 },
    { rail_width: RAIL_WIDTH_BOUNDS.max + 1 },
    { rail_width: 300.5 },
    { rail_width: "300" },
    { artifact_width: ARTIFACT_WIDTH_BOUNDS.max + 1 },
    { artifact_width: 400.5 },
    { artifact_width: "400" },
    { rail_collapsed: 1 },
    { detail_expanded: "yes" },
    { rail_panels: "none" },
    { rail_picker: "A".repeat(64) },
    { rail_picker: "a".repeat(63) },
    { rail_picker: 1 },
    { auto_open_edits: "on" },
    { auto_open_edits: null },
    { rail_panels: null },
    { rail_panels: ["threads"] },
    { rail_tab: "threads" },
    { rail_tab: null },
    { workbench_editor_width: WORKBENCH_EDITOR_WIDTH_BOUNDS.min - 1 },
    { workbench_editor_width: WORKBENCH_EDITOR_WIDTH_BOUNDS.max + 1 },
    { workbench_editor_width: 500.5 },
    { workbench_editor_width: "500" },
  ])("refuses %o", (body) => {
    expect(uiPreferencesSchema.safeParse(body).success).toBe(false);
  });

  it("accepts the width bounds themselves", () => {
    for (const w of [ARTIFACT_WIDTH_BOUNDS.min, ARTIFACT_WIDTH_BOUNDS.max]) {
      expect(uiPreferencesSchema.parse({ artifact_width: w })).toEqual({ artifact_width: w });
    }
    for (const w of [RAIL_WIDTH_BOUNDS.min, RAIL_WIDTH_BOUNDS.max]) {
      expect(uiPreferencesSchema.parse({ rail_width: w })).toEqual({ rail_width: w });
    }
  });
});

describe("readUiPreferences", () => {
  it("keeps valid keys and drops unknown or invalid ones", () => {
    expect(
      readUiPreferences({
        rail_collapsed: false,
        detail_expanded: true,
        artifact_width: 12,
        old_key: 1,
        threads_share: 2,
      }),
    ).toEqual({ rail_collapsed: false, detail_expanded: true });
  });

  it("reads a stored rail width, dropping one out of bounds (KOBE-305)", () => {
    expect(readUiPreferences({ rail_width: 360 })).toEqual({ rail_width: 360 });
    expect(readUiPreferences({ rail_width: null })).toEqual({ rail_width: null });
    expect(readUiPreferences({ rail_width: 9000 })).toEqual({});
  });

  it("reads a stored Workbench editor width, dropping one out of bounds (KOBE-459)", () => {
    expect(readUiPreferences({ workbench_editor_width: 700 })).toEqual({
      workbench_editor_width: 700,
    });
    expect(readUiPreferences({ workbench_editor_width: 10 })).toEqual({});
  });

  it("reads the auto-open switch, dropping a non-boolean (KOBE-489)", () => {
    expect(readUiPreferences({ auto_open_edits: true })).toEqual({ auto_open_edits: true });
    expect(readUiPreferences({ auto_open_edits: 1 })).toEqual({});
  });

  it("drops a share outside the rail's bounds instead of clamping it", () => {
    expect(readUiPreferences({ threads_share: 0.95 })).toEqual({});
    expect(readUiPreferences({ threads_share: 0.8 })).toEqual({ threads_share: 0.8 });
  });

  it.each([null, undefined, [], "x", 3])("reads %o as no preferences", (raw) => {
    expect(readUiPreferences(raw)).toEqual({});
  });
});

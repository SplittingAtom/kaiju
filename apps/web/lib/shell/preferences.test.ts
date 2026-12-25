// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyCanvasWidth,
  createPreferencesSaver,
  loadPreferences,
  loadStoredPreferences,
  PREFERENCES_PATH,
  readPreferences,
  spaceRightOfRail,
  toWire,
} from "./preferences";
import { SEEN_RELEASE_NOTES_MAX } from "@kaiju/protocol";
import { SEEN_NOTES_MAX } from "@kaiju/guide/whats-new";

/** KOBE-202 (CE8): layout preferences, applied when they still fit and saved debounced. */
describe("apply (ac-3)", () => {
  it("applies a width that fits beside the conversation's floor, else the default", () => {
    expect(applyCanvasWidth(600, 1000)).toBe(600); // 600 + 400 = 1000
    expect(applyCanvasWidth(601, 1000)).toBeNull(); // wider than the space now holds
    expect(applyCanvasWidth(359, 2000)).toBeNull(); // under the column's floor
    expect(applyCanvasWidth(360, 700)).toBeNull(); // both floors don't fit
    expect(applyCanvasWidth(null, 1000)).toBeNull();
    expect(applyCanvasWidth(undefined, 1000)).toBeNull();
  });
});

describe("wire", () => {
  it("reads the camel-cased response and drops malformed values", () => {
    expect(
      readPreferences({
        preferences: { railCollapsed: true, threadsShare: 0.4, artifactWidth: 720 },
      }),
      // The Threads share (KOBE-198) is no longer read since KOBE-453.
    ).toEqual({ railCollapsed: true, canvasWidth: 720 });
    expect(readPreferences({ preferences: { artifactWidth: null } })).toEqual({
      canvasWidth: null,
    });
    expect(
      readPreferences({
        preferences: { railCollapsed: "yes", threadsShare: "0.4", artifactWidth: 1.5 },
      }),
    ).toEqual({});
    expect(readPreferences(null)).toEqual({});
    expect(readPreferences({ preferences: [] })).toEqual({});
    // KOBE-208: the Detail toggle.
    expect(readPreferences({ preferences: { detailExpanded: true } })).toEqual({
      detailExpanded: true,
    });
    expect(readPreferences({ preferences: { detailExpanded: 1 } })).toEqual({});
    // KOBE-305: the rail's width.
    expect(readPreferences({ preferences: { railWidth: 360 } })).toEqual({ railWidth: 360 });
    expect(readPreferences({ preferences: { railWidth: null } })).toEqual({ railWidth: null });
    expect(readPreferences({ preferences: { railWidth: 9000 } })).toEqual({});
    expect(readPreferences({ preferences: { railPanels: "files" } })).toEqual({
      railPanels: "files",
    });
    expect(readPreferences({ preferences: { railPanels: "none" } })).toEqual({});
    // KOBE-448: the rail section's last tab.
    expect(readPreferences({ preferences: { railTab: "apps" } })).toEqual({ railTab: "apps" });
    expect(readPreferences({ preferences: { railTab: "threads" } })).toEqual({});
    // KOBE-459: the Workbench editor rail's width.
    expect(readPreferences({ preferences: { workbenchEditorWidth: 640 } })).toEqual({
      workbenchEditorWidth: 640,
    });
    expect(readPreferences({ preferences: { workbenchEditorWidth: 12 } })).toEqual({});
    // KOBE-460: the rail's picker, an app id or null.
    const picker = "b".repeat(64);
    expect(readPreferences({ preferences: { railPicker: picker } })).toEqual({
      railPicker: picker,
    });
    expect(readPreferences({ preferences: { railPicker: null } })).toEqual({ railPicker: null });
    expect(readPreferences({ preferences: { railPicker: "x" } })).toEqual({});
    // KOBE-489: the proposed-edit card's auto-open switch.
    expect(readPreferences({ preferences: { autoOpenEdits: true } })).toEqual({
      autoOpenEdits: true,
    });
    expect(readPreferences({ preferences: { autoOpenEdits: "yes" } })).toEqual({});
    // KOBE-806: the code editor's line-wrap toggle.
    expect(readPreferences({ preferences: { editorLineWrap: false } })).toEqual({
      editorLineWrap: false,
    });
    expect(readPreferences({ preferences: { editorLineWrap: 0 } })).toEqual({});
    expect(toWire({ editorLineWrap: false })).toEqual({ editor_line_wrap: false });
    // KOBE-913: the collapsed columns, per window band.
    const columns = { wide: { conversation: true }, medium: { artifact: true } };
    expect(readPreferences({ preferences: { collapsedColumns: columns } })).toEqual({
      collapsedColumns: columns,
    });
    expect(readPreferences({ preferences: { collapsedColumns: { phone: {} } } })).toEqual({});
    expect(toWire({ collapsedColumns: columns })).toEqual({ collapsed_columns: columns });
    // KOBE-917: split conversations' arrangement and dividers, per window band.
    const split = {
      wide: { arrangement: "side_by_side" as const, side: 0.4 },
      medium: { stacked: 0.6 },
    };
    expect(readPreferences({ preferences: { splitPanes: split } })).toEqual({ splitPanes: split });
    expect(readPreferences({ preferences: { splitPanes: { wide: { side: "x" } } } })).toEqual({});
    expect(toWire({ splitPanes: split })).toEqual({ split_panes: split });
  });

  it("reads the last seen release notes per audience and the account's creation (KOBE-1000)", () => {
    expect(
      readPreferences({
        preferences: {
          lastSeenReleaseMember: "2026-12-11-whats-new",
          lastSeenReleaseAdmin: "2026-12-10-ha",
        },
        accountCreatedAt: "2026-12-01T10:00:00.000Z",
      }),
    ).toEqual({
      lastSeenReleaseMember: "2026-12-11-whats-new",
      lastSeenReleaseAdmin: "2026-12-10-ha",
      accountCreatedAt: "2026-12-01T10:00:00.000Z",
    });
    expect(
      readPreferences({
        preferences: { lastSeenReleaseMember: "latest" },
        accountCreatedAt: "soon",
      }),
    ).toEqual({});
    expect(
      toWire({
        lastSeenReleaseMember: "2026-12-11-a",
        lastSeenReleaseAdmin: "2026-12-11-b",
        accountCreatedAt: "x",
      }),
    ).toEqual({
      last_seen_release_member: "2026-12-11-a",
      last_seen_release_admin: "2026-12-11-b",
    });
  });

  it("reads and writes the console sparklines' range (KOBE-978)", () => {
    expect(readPreferences({ preferences: { consoleTrendDays: 30 } })).toEqual({
      consoleTrendDays: 30,
    });
    expect(readPreferences({ preferences: { consoleTrendDays: 14 } })).toEqual({});
    expect(toWire({ consoleTrendDays: 7 })).toEqual({ console_trend_days: 7 });
  });

  it("reads and writes the seen release notes' ids (KOBE-1010)", () => {
    const ids = ["2026-12-11-2100-a", "2026-12-12-0900-b"];
    expect(readPreferences({ preferences: { seenReleaseNotes: ids } })).toEqual({
      seenReleaseNotes: ids,
    });
    expect(readPreferences({ preferences: { seenReleaseNotes: ["nope"] } })).toEqual({});
    expect(toWire({ seenReleaseNotes: ids })).toEqual({ seen_release_notes: ids });
    // The guide bounds the list as the protocol does.
    expect(SEEN_NOTES_MAX).toBe(SEEN_RELEASE_NOTES_MAX);
  });

  it("writes only the keys that changed, in wire casing", () => {
    expect(toWire({ railCollapsed: false })).toEqual({ rail_collapsed: false });
    expect(toWire({ railWidth: 360, canvasWidth: null })).toEqual({
      rail_width: 360,
      artifact_width: null,
    });
    expect(toWire({ detailExpanded: false })).toEqual({ detail_expanded: false });
    expect(toWire({ railWidth: 400 })).toEqual({ rail_width: 400 });
    expect(toWire({ railWidth: null })).toEqual({ rail_width: null });
    expect(toWire({ railPanels: "threads" })).toEqual({ rail_panels: "threads" });
    expect(toWire({ railTab: "apps" })).toEqual({ rail_tab: "apps" });
    expect(toWire({ workbenchEditorWidth: null })).toEqual({ workbench_editor_width: null });
    expect(toWire({ railPicker: null })).toEqual({ rail_picker: null });
    expect(toWire({ autoOpenEdits: false })).toEqual({ auto_open_edits: false });
    expect(toWire({})).toEqual({});
  });
});

/** KOBE-1131: the canvas was "the artifact column"; its stored preferences keep their old names. */
describe("the canvas's stored preferences under their pre-rename names", () => {
  it("restores a width and a collapsed canvas stored as the artifact column's", () => {
    expect(
      readPreferences({
        preferences: { artifactWidth: 640, collapsedColumns: { wide: { artifact: true } } },
      }),
    ).toEqual({ canvasWidth: 640, collapsedColumns: { wide: { artifact: true } } });
  });

  it("saves the canvas's width under the old wire key", () => {
    expect(toWire({ canvasWidth: 640 })).toEqual({ artifact_width: 640 });
  });
});

describe("load", () => {
  it("logs a failure and returns the defaults", async () => {
    const log = vi.fn();
    const fetchFn = vi.fn(async () => Response.json({ code: "server_error" }, { status: 500 }));
    expect(await loadPreferences(fetchFn, log)).toEqual({});
    expect(log).toHaveBeenCalledOnce();
    expect(await loadStoredPreferences(fetchFn, log)).toBeNull();
  });

  it("survives a network failure", async () => {
    const log = vi.fn();
    const fetchFn = vi.fn(async () => {
      throw new TypeError("offline");
    });
    expect(await loadPreferences(fetchFn, log)).toEqual({});
    expect(log).toHaveBeenCalledOnce();
  });
});

describe("save", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const putFetch = () =>
    vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ preferences: {} }),
    );
  const bodies = (fetchFn: ReturnType<typeof putFetch>) =>
    fetchFn.mock.calls.map(([input, init]) => ({
      path: String(input),
      method: init?.method,
      body: JSON.parse(String(init?.body)) as unknown,
    }));

  it("debounces changes into one PUT of the keys that changed", async () => {
    const fetchFn = putFetch();
    const saver = createPreferencesSaver({ fetchFn, delayMs: 500 });
    saver.save({ railWidth: 330 });
    saver.save({ railWidth: 320 });
    await vi.advanceTimersByTimeAsync(400);
    saver.save({ railCollapsed: true });
    expect(fetchFn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(bodies(fetchFn)).toEqual([
      { path: PREFERENCES_PATH, method: "PUT", body: { rail_width: 320, rail_collapsed: true } },
    ]);
  });

  it("flushes what is queued at once, and nothing when nothing is", async () => {
    const fetchFn = putFetch();
    const saver = createPreferencesSaver({ fetchFn, delayMs: 500 });
    saver.flush();
    expect(fetchFn).not.toHaveBeenCalled();
    saver.save({ canvasWidth: 640 });
    saver.flush();
    expect(bodies(fetchFn)).toEqual([
      { path: PREFERENCES_PATH, method: "PUT", body: { artifact_width: 640 } },
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it("lets a flush outlive the page when asked (keepalive)", () => {
    const fetchFn = putFetch();
    const saver = createPreferencesSaver({ fetchFn, delayMs: 500 });
    saver.save({ railCollapsed: true });
    saver.flush({ keepalive: true });
    expect(fetchFn.mock.calls[0]?.[1]).toMatchObject({ method: "PUT", keepalive: true });
    saver.save({ railCollapsed: false });
    saver.flush();
    expect(fetchFn.mock.calls[1]?.[1]?.keepalive).toBeUndefined();
  });

  it("logs a failed save and never throws", async () => {
    const log = vi.fn();
    const fetchFn = vi.fn(async () => Response.json({ code: "x" }, { status: 400 }));
    const saver = createPreferencesSaver({ fetchFn, delayMs: 10, log });
    saver.save({ railCollapsed: false });
    await vi.advanceTimersByTimeAsync(20);
    await vi.waitFor(() => expect(log).toHaveBeenCalledOnce());
  });
});

describe("a refused editor_line_wrap write (an older server, KOBE-806)", () => {
  it("is logged once, not thrown, and the next write still goes out", async () => {
    vi.useFakeTimers();
    const log = vi.fn();
    const fetchFn = vi.fn(async () => Response.json({ code: "invalid" }, { status: 400 }));
    const saver = createPreferencesSaver({ fetchFn, delayMs: 10, log });
    saver.save({ editorLineWrap: false });
    await vi.advanceTimersByTimeAsync(20);
    await vi.waitFor(() => expect(log).toHaveBeenCalledOnce());
    saver.save({ editorLineWrap: true });
    await vi.advanceTimersByTimeAsync(20);
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(2));
    vi.useRealTimers();
  });
});

describe("spaceRightOfRail", () => {
  const grid = (artifact: number, conversation: number) => {
    const el = document.createElement("div");
    for (const [name, width] of [
      ["rail", 280],
      ["artifact", artifact],
      ["conversation", conversation],
    ] as const) {
      const child = document.createElement("div");
      child.setAttribute("data-shell-region", name);
      child.getBoundingClientRect = () => ({ width }) as DOMRect;
      el.append(child);
    }
    return el;
  };

  it("is the artifact column and the conversation together, as laid out", () => {
    expect(spaceRightOfRail(grid(0, 1000))).toBe(1000);
    expect(spaceRightOfRail(grid(400, 600))).toBe(1000);
  });

  it("is null when the grid isn't there or not laid out", () => {
    expect(spaceRightOfRail(null)).toBeNull();
    expect(spaceRightOfRail(grid(0, 0))).toBeNull();
    expect(spaceRightOfRail(document.createElement("div"))).toBeNull();
  });
});

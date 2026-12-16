import { describe, expect, it } from "vitest";
import { capRows } from "./use-audit-feed";
import {
  cleanSearch,
  filterChips,
  filtersOf,
  readViewState,
  writeViewState,
  type ViewState,
} from "./view-state";

const ACTOR = "00000000-0000-4000-8000-0000000000bb";
const TEAM = "00000000-0000-4000-8000-0000000000aa";
const EVENT = "00000000-0000-4000-8000-0000000000e1";
const NOW = Date.parse("2026-12-14T12:00:00Z");

describe("audit viewer URL state (KOBE-972)", () => {
  it("round-trips a view and its open event, leaving the search out", () => {
    const view: ViewState = {
      action: "git.push.allowed",
      category: "git",
      actorId: ACTOR,
      teamId: TEAM,
      range: "custom",
      since: "2026-12-01T00:00:00.000Z",
      until: "2026-12-02T00:00:00.000Z",
    };
    const query = writeViewState(view, EVENT);
    expect(query).toBe(
      `?action=git.push.allowed&category=git&actorId=${ACTOR}&teamId=${TEAM}` +
        "&range=custom&since=2026-12-01T00%3A00%3A00.000Z&until=2026-12-02T00%3A00%3A00.000Z" +
        `&event=${EVENT}`,
    );
    expect(readViewState(query, { teamFilter: true })).toEqual({ view, eventId: EVENT });
    expect(writeViewState({ range: "all" })).toBe("");
    // Search text may name people: never written to, nor read from, the URL.
    expect(writeViewState({ range: "all", q: "Ada Lovelace" })).toBe("");
    expect(readViewState("?q=Ada", { teamFilter: true }).view).toEqual({ range: "all" });
  });

  it("drops values that don't fit, and the Workspace filter where there is none", () => {
    const { view, eventId } = readViewState(
      `?q=${"x".repeat(201)}&action=DROP TABLE&category=nope&actorId=bob&teamId=${TEAM}` +
        "&range=forever&since=yesterday&event=1",
      { teamFilter: false },
    );
    expect(view).toEqual({ range: "all" });
    expect(eventId).toBeUndefined();
    // Bounds without a range are a custom range; a preset ignores them.
    expect(readViewState("?since=2026-12-01T00:00:00Z", { teamFilter: true }).view).toEqual({
      range: "custom",
      since: "2026-12-01T00:00:00.000Z",
    });
    expect(
      readViewState("?range=24h&since=2026-12-01T00:00:00Z", { teamFilter: true }).view,
    ).toEqual({ range: "24h" });
    // The console home's tiles link with a category only (KOBE-852).
    expect(readViewState("?category=approval", { teamFilter: false }).view).toEqual({
      range: "all",
      category: "approval",
    });
  });

  it("turns presets into a start time at each load", () => {
    expect(filtersOf({ range: "15m" }, NOW)).toEqual({ since: "2026-12-14T11:45:00.000Z" });
    expect(filtersOf({ range: "7d", q: "x" }, NOW)).toEqual({
      q: "x",
      since: "2026-12-07T12:00:00.000Z",
    });
    expect(filtersOf({ range: "all" }, NOW)).toEqual({});
    expect(filtersOf({ range: "custom", until: "2026-12-02T00:00:00.000Z" }, NOW)).toEqual({
      until: "2026-12-02T00:00:00.000Z",
    });
  });

  it("cleans a search like the server: trimmed, 3-200 characters, one line", () => {
    expect(cleanSearch("  repo ")).toBe("repo");
    expect(cleanSearch(" ab ")).toBeUndefined();
    expect(cleanSearch("   ")).toBeUndefined();
    expect(cleanSearch("a\nb")).toBeUndefined();
    expect(cleanSearch("x".repeat(200))).toHaveLength(200);
    expect(cleanSearch("x".repeat(201))).toBeUndefined();
  });

  it("names each active filter as a chip that removes only itself", () => {
    const view: ViewState = { q: "repo", actorId: ACTOR, range: "1h" };
    const chips = filterChips(view, {
      actor: () => "Bob",
      team: () => "Finance",
      date: (iso) => iso,
    });
    expect(chips.map((c) => c.label)).toEqual(["Search: repo", "Actor: Bob", "Time: last hour"]);
    expect(chips[0]?.without).toEqual({ actorId: ACTOR, range: "1h" });
    expect(chips[2]?.without).toEqual({ q: "repo", actorId: ACTOR, range: "all" });
  });
});

describe("the client list cap", () => {
  it("keeps the newest rows and says how many older ones it dropped", () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({ seq: 7 - i }));
    expect(capRows(rows, 5)).toEqual({ rows: rows.slice(0, 5), dropped: 2 });
    expect(capRows(rows, 10)).toEqual({ rows, dropped: 0 });
  });
});

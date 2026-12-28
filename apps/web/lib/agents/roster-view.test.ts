// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { row } from "../../components/agents/roster-fixtures";
import {
  applyRosterView,
  DEFAULT_ROSTER_VIEW,
  narrowed,
  rememberedRosterView,
  rememberRosterView,
  rosterCountLabel,
  rosterSorts,
  statusFilterOptions,
} from "./roster-view";

const A = row({ agentId: "a", name: "beta", ownerName: "Zoe", updatedAt: "2026-11-03T10:00:00Z" });
const B = row({
  agentId: "b",
  name: "Alpha",
  slug: "alpha",
  description: "Writes release notes.",
  ownerName: "Bob",
  dangerous: true,
  updatedAt: "2026-11-01T10:00:00Z",
});
const C = row({
  agentId: "c",
  kind: "gallery",
  name: "Gamma",
  ownerName: null,
  status: "proposed",
  updateAvailable: true,
  currentVersion: 3,
  updatedAt: "2026-11-02T10:00:00Z",
});
const ROWS = [A, B, C];
const names = (rows: readonly { name: string }[]) => rows.map((r) => r.name);

beforeEach(() => localStorage.clear());

describe("applyRosterView", () => {
  it("sorts by name by default, ignoring case", () => {
    expect(names(applyRosterView(ROWS, DEFAULT_ROSTER_VIEW))).toEqual(["Alpha", "beta", "Gamma"]);
  });

  it("sorts by recently updated, owner and status", () => {
    const view = DEFAULT_ROSTER_VIEW;
    expect(names(applyRosterView(ROWS, { ...view, sort: "updated" }))).toEqual([
      "beta",
      "Gamma",
      "Alpha",
    ]);
    // Owner as shown: "Bob", "Kaiju gallery", "Zoe".
    expect(names(applyRosterView(ROWS, { ...view, sort: "owner" }))).toEqual([
      "Alpha",
      "Gamma",
      "beta",
    ]);
    expect(names(applyRosterView(ROWS, { ...view, sort: "status" }))).toEqual([
      "Alpha",
      "beta",
      "Gamma",
    ]);
  });

  it("searches name, slug, description and owner, trimmed and ignoring case", () => {
    const view = DEFAULT_ROSTER_VIEW;
    expect(names(applyRosterView(ROWS, { ...view, query: "  RELEASE " }))).toEqual(["Alpha"]);
    expect(names(applyRosterView(ROWS, { ...view, query: "zoe" }))).toEqual(["beta"]);
    expect(names(applyRosterView(ROWS, { ...view, query: "gallery" }))).toEqual(["Gamma"]);
    expect(names(applyRosterView(ROWS, { ...view, query: "nothing" }))).toEqual([]);
  });

  it("filters by status, Dangerous and Update available", () => {
    const view = DEFAULT_ROSTER_VIEW;
    expect(names(applyRosterView(ROWS, { ...view, status: "proposed" }))).toEqual(["Gamma"]);
    expect(names(applyRosterView(ROWS, { ...view, dangerous: true }))).toEqual(["Alpha"]);
    expect(names(applyRosterView(ROWS, { ...view, updateAvailable: true }))).toEqual(["Gamma"]);
  });

  it("returns a new array and leaves the rows as they were", () => {
    const input = [A, B, C];
    applyRosterView(input, { ...DEFAULT_ROSTER_VIEW, sort: "updated" });
    expect(input).toEqual([A, B, C]);
  });
});

describe("narrowed", () => {
  it("is true only while a search or filter hides rows (sort does not)", () => {
    expect(narrowed(DEFAULT_ROSTER_VIEW)).toBe(false);
    expect(narrowed({ ...DEFAULT_ROSTER_VIEW, sort: "updated" })).toBe(false);
    expect(narrowed({ ...DEFAULT_ROSTER_VIEW, query: " " })).toBe(false);
    expect(narrowed({ ...DEFAULT_ROSTER_VIEW, query: "a" })).toBe(true);
    expect(narrowed({ ...DEFAULT_ROSTER_VIEW, dangerous: true })).toBe(true);
  });
});

describe("rosterSorts and statusFilterOptions", () => {
  it("offers no owner sort on Personal, where every agent is the viewer's", () => {
    expect(rosterSorts("personal")).not.toContain("owner");
    expect(rosterSorts("team")).toContain("owner");
  });

  it("lists the statuses present plus the chosen one, labelled for the tab", () => {
    const options = statusFilterOptions(
      [row({ status: "not_published" }), row({ status: "active" })],
      "personal",
      "archived",
    );
    expect(options).toEqual([
      { value: "active", label: "Active" },
      { value: "not_published", label: "Draft" },
      { value: "archived", label: "Archived" },
    ]);
    expect(statusFilterOptions([row({ status: "not_published" })], "team", "all")).toEqual([
      { value: "not_published", label: "Not published yet" },
    ]);
  });
});

describe("remembered view", () => {
  it("remembers sort and filters per tab, never the search text", () => {
    rememberRosterView("team", {
      query: "secret",
      status: "proposed",
      dangerous: true,
      updateAvailable: false,
      sort: "updated",
    });
    expect(rememberedRosterView("team")).toEqual({
      query: "",
      status: "proposed",
      dangerous: true,
      updateAvailable: false,
      sort: "updated",
    });
    expect(rememberedRosterView("site")).toEqual(DEFAULT_ROSTER_VIEW);
  });

  it("falls back to the default for stored values it does not know", () => {
    localStorage.setItem("kaiju.agents.view.team", "{not json");
    expect(rememberedRosterView("team")).toEqual(DEFAULT_ROSTER_VIEW);
    localStorage.setItem(
      "kaiju.agents.view.team",
      JSON.stringify({ sort: "colour", status: "gone", dangerous: "yes" }),
    );
    expect(rememberedRosterView("team")).toEqual(DEFAULT_ROSTER_VIEW);
  });

  it("drops a remembered owner sort on Personal", () => {
    localStorage.setItem("kaiju.agents.view.personal", JSON.stringify({ sort: "owner" }));
    expect(rememberedRosterView("personal").sort).toBe("name");
  });
});

describe("rosterCountLabel", () => {
  it("pluralises on the total", () => {
    expect(rosterCountLabel(1, 1)).toBe("1 agent");
    expect(rosterCountLabel(0, 1)).toBe("0 of 1 agent");
    expect(rosterCountLabel(2, 5)).toBe("2 of 5 agents");
    expect(rosterCountLabel(3, 3)).toBe("3 agents");
  });
});

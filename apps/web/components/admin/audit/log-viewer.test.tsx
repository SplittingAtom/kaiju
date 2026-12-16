// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../../lib/testing/must";
import { SiteAuditPage } from "../site/audit-page";
import { TeamAuditPage } from "../team/audit-page";
import { forbidNativeConfirm, ME, renderSite, renderTeam, stubApi, TEAM } from "../testing";

/** KOBE-972: the shared audit log viewer, through both panes that use it. */

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const LIST = "GET /v1/team/audit?limit=50";
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BOB = "00000000-0000-4000-8000-0000000000bb";
const TEAM_B = "00000000-0000-4000-8000-0000000000aa";

const event = (seq: number, over: Record<string, unknown> = {}) => ({
  id: ID(seq),
  seq,
  at: new Date(Date.now() - (100 - seq) * 60_000).toISOString(),
  team_id: TEAM.id,
  actor: { kind: "user", id: BOB, name: "Bob", email: "bob@x.io" },
  action: "identity.member.removed",
  target: { userId: BOB, repository: `repo-${seq}` },
  ...over,
});

function stubTeam(routes: Record<string, unknown> = {}) {
  return stubApi({
    "GET /v1/team/break-glass": [200, { active: [], recent: [] }],
    "GET /v1/team/members": [
      200,
      { members: [{ user_id: BOB, name: "Bob", email: "bob@x.io", role: "member" }] },
    ],
    [LIST]: [200, { events: [event(10), event(9)], next_cursor: null }],
    ...(routes as Record<string, readonly [number, unknown?]>),
  });
}

const grid = () => screen.findByRole("grid", { name: "Audit events, newest first" });
const urls = (calls: readonly { url: string }[]) => calls.map((c) => c.url);

async function openRow(n: number) {
  await userEvent.click(must(within(await grid()).getAllByRole("row")[n]));
  return screen.findByRole("dialog");
}

describe("search, filters and the URL", () => {
  it("searches on the server, keeps the view in the URL and shows it as a chip", async () => {
    const calls = stubTeam({
      "GET /v1/team/audit?limit=50&q=repo-9": [200, { events: [event(9)], next_cursor: null }],
    });
    renderTeam(<TeamAuditPage />);
    await grid();
    await userEvent.type(screen.getByRole("searchbox", { name: "Search" }), "repo-9{Enter}");
    await waitFor(() =>
      expect(within(screen.getByRole("grid")).getAllByRole("row")).toHaveLength(2),
    );
    expect(urls(calls)).toContain("/v1/team/audit?limit=50&q=repo-9");
    // Search text may name people: it never goes into the URL (coordinator decision).
    expect(window.location.search).toBe("");
    const chip = screen.getByRole("button", { name: "Remove filter Search: repo-9" });
    await userEvent.click(chip);
    await waitFor(() =>
      expect(urls(calls).filter((u) => u === "/v1/team/audit?limit=50")).toHaveLength(2),
    );
  });

  it("opens a shared view from the URL: category, actor and a time preset, never a search", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));
    window.history.replaceState(
      null,
      "",
      `/admin/team/audit?q=repo&category=identity&actorId=${BOB}&range=1h&teamId=${TEAM_B}&event=bad`,
    );
    const since = encodeURIComponent("2026-12-14T11:00:00.000Z");
    const calls = stubTeam({
      [`GET /v1/team/audit?limit=50&category=identity&actorId=${BOB}&since=${since}`]: [
        200,
        { events: [event(10)], next_cursor: null },
      ],
    });
    renderTeam(<TeamAuditPage />);
    await grid();
    // The Workspace view has no Workspace filter: a teamId in the link is dropped.
    expect(urls(calls).some((u) => u.includes("teamId"))).toBe(false);
    expect(urls(calls).some((u) => u.includes("q="))).toBe(false);
    for (const label of ["Category: identity", "Actor: Bob (bob@x.io)", "Time: last hour"]) {
      expect(screen.getByRole("button", { name: `Remove filter ${label}` })).toBeTruthy();
    }
    expect(screen.queryByLabelText("Workspace")).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Workspace" })).toBeNull();
  });

  it("refuses a search the server would refuse before asking it", async () => {
    const calls = stubTeam();
    renderTeam(<TeamAuditPage />);
    await grid();
    await userEvent.type(screen.getByRole("searchbox", { name: "Search" }), "ab{Enter}");
    expect(await screen.findByText(/3 to 200 characters/)).toBeTruthy();
    await userEvent.clear(screen.getByRole("searchbox", { name: "Search" }));
    await userEvent.type(screen.getByRole("searchbox", { name: "Search" }), "x".repeat(200));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), {
      target: { value: "x".repeat(201) },
    });
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(await screen.findByText(/3 to 200 characters/)).toBeTruthy();
    expect(urls(calls).some((u) => u.includes("q="))).toBe(false);
  });

  it("adds a filter from the detail panel: actor, action or a target value", async () => {
    const calls = stubTeam({
      "GET /v1/team/audit?limit=50&action=identity.member.removed": [
        200,
        { events: [event(10)], next_cursor: null },
      ],
      "GET /v1/team/audit?limit=50&action=identity.member.removed&q=repo-10": [
        200,
        { events: [event(10)], next_cursor: null },
      ],
    });
    renderTeam(<TeamAuditPage />);
    let panel = await openRow(1);
    await userEvent.click(
      within(panel).getByRole("button", { name: "Filter by action identity.member.removed" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(urls(calls)).toContain("/v1/team/audit?limit=50&action=identity.member.removed");
    panel = await openRow(1);
    await userEvent.click(within(panel).getByRole("button", { name: "Search for repo-10" }));
    await waitFor(() =>
      expect(urls(calls)).toContain(
        "/v1/team/audit?limit=50&action=identity.member.removed&q=repo-10",
      ),
    );
  });
});

describe("the list", () => {
  it("moves with j/k and arrows, opens with Enter, closes with Escape, / finds the search", async () => {
    stubTeam();
    renderTeam(<TeamAuditPage />);
    const g = await grid();
    g.focus();
    const activeRow = () => document.getElementById(must(g.getAttribute("aria-activedescendant")));
    expect(activeRow()?.getAttribute("data-seq")).toBe("10");
    await userEvent.keyboard("j");
    expect(activeRow()?.getAttribute("data-seq")).toBe("9");
    await userEvent.keyboard("{ArrowDown}");
    expect(activeRow()?.getAttribute("data-seq")).toBe("9");
    await userEvent.keyboard("k");
    expect(activeRow()?.getAttribute("aria-selected")).toBe("true");
    expect(activeRow()?.getAttribute("data-seq")).toBe("10");
    await userEvent.keyboard("{Enter}");
    const panel = await screen.findByRole("dialog", { name: "Event 10: identity.member.removed" });
    expect(window.location.search).toBe(`?event=${ID(10)}`);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(panel.isConnected).toBe(false);
    expect(document.activeElement).toBe(g);
    expect(window.location.search).toBe("");
    await userEvent.keyboard("/");
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search" }));
  });

  it("keeps the active row rendered however far the keys move it", async () => {
    const many = Array.from({ length: 120 }, (_, i) => event(200 - i));
    stubTeam({ [LIST]: [200, { events: many, next_cursor: null }] });
    renderTeam(<TeamAuditPage />);
    const g = await grid();
    g.focus();
    await userEvent.keyboard("{End}");
    const id = must(g.getAttribute("aria-activedescendant"));
    expect(document.getElementById(id)?.getAttribute("data-seq")).toBe("81");
    await userEvent.keyboard("{Home}{PageDown}{PageDown}{PageDown}{PageDown}{PageDown}{PageDown}");
    const next = must(g.getAttribute("aria-activedescendant"));
    expect(document.getElementById(next)?.getAttribute("data-seq")).toBe("140");
  });

  it("loads older pages as the end comes near, with the same filters", async () => {
    const calls = stubTeam({
      [LIST]: [200, { events: [event(10), event(9)], next_cursor: "9" }],
      "GET /v1/team/audit?limit=50&before=9": [
        200,
        { events: [event(8), event(7)], next_cursor: null },
      ],
    });
    renderTeam(<TeamAuditPage />);
    const g = await grid();
    await waitFor(() => expect(within(g).getAllByRole("row")).toHaveLength(5));
    expect(urls(calls)).toContain("/v1/team/audit?limit=50&before=9");
    expect(g.getAttribute("aria-rowcount")).toBe("5");
    expect(screen.getByText(/4 events: the whole log for these filters/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load older events" })).toBeNull();
  });
});

describe("Follow", () => {
  it("puts newer events on top and announces them; pauses while scrolled or open", async () => {
    const calls = stubTeam({
      "GET /v1/team/audit?limit=200&after=10": [
        [200, { events: [event(11), event(12)], next_cursor: null }],
        [200, { events: [], next_cursor: null }],
      ],
    });
    renderTeam(<TeamAuditPage />);
    const g = await grid();
    const follow = screen.getByRole("button", { name: "Follow" });
    await userEvent.click(follow);
    expect(follow.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() =>
      expect(must(within(g).getAllByRole("row")[1]).getAttribute("data-seq")).toBe("12"),
    );
    expect(urls(calls)).toContain("/v1/team/audit?limit=200&after=10");
    expect(screen.getByText("2 events new are at the top.")).toBeTruthy();

    Object.defineProperty(g, "scrollTop", { value: 200, configurable: true });
    fireEvent.scroll(g);
    expect(await screen.findByText("Paused while scrolled down")).toBeTruthy();
    Object.defineProperty(g, "scrollTop", { value: 0, configurable: true });
    fireEvent.scroll(g);
    await waitFor(() => expect(screen.queryByText(/Paused while/)).toBeNull());
    await userEvent.click(follow);
    expect(follow.getAttribute("aria-pressed")).toBe("false");
  });
});

describe("Follow on an empty view", () => {
  it("starts after the newest event of the log, not from the beginning", async () => {
    const calls = stubTeam({
      "GET /v1/team/audit?limit=50&category=git": [200, { events: [], next_cursor: null }],
      "GET /v1/team/audit?limit=1": [200, { events: [event(40)], next_cursor: "40" }],
      "GET /v1/team/audit?limit=200&category=git&after=40": [
        200,
        { events: [event(41, { action: "git.push.allowed" })], next_cursor: null },
      ],
    });
    window.history.replaceState(null, "", "/admin/team/audit?category=git");
    renderTeam(<TeamAuditPage />);
    expect(await screen.findAllByText("No events match these filters.")).not.toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Follow" }));
    expect(await screen.findByRole("grid")).toBeTruthy();
    expect(urls(calls)).toContain("/v1/team/audit?limit=1");
    expect(urls(calls).some((u) => u.includes("after=0"))).toBe(false);
  });
});

describe("export and permalinks", () => {
  it("exports the filtered view as CSV or NDJSON through the export endpoint", async () => {
    const created: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((b) => {
      created.push(b as Blob);
      return "blob:x";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    // The download link's click would navigate the test window.
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const calls = stubTeam({
      "GET /v1/team/audit?limit=50&q=repo": [200, { events: [event(10)], next_cursor: null }],
      "GET /v1/team/audit/export?q=repo&format=csv": [200, "seq,id\r\n10,x\r\n"],
      "GET /v1/team/audit/export?q=repo&format=jsonl": [
        429,
        { code: "rate_limited", message: "Try the export again in a minute." },
      ],
    });
    renderTeam(<TeamAuditPage />);
    await grid();
    await userEvent.type(screen.getByRole("searchbox", { name: "Search" }), "repo{Enter}");
    await waitFor(() => expect(urls(calls)).toContain("/v1/team/audit?limit=50&q=repo"));
    const group = screen.getByRole("group", { name: "Export the filtered view" });
    await userEvent.click(within(group).getByRole("button", { name: "CSV" }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(click).toHaveBeenCalledTimes(1);
    expect(
      calls.find((c) => c.url.startsWith("/v1/team/audit/export"))?.headers.get("x-kaiju-team"),
    ).toBe(TEAM.id);
    await userEvent.click(within(group).getByRole("button", { name: "NDJSON" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/again in a minute/);
  });

  it("opens a permalinked event (even one not loaded) and copies an event's link", async () => {
    window.history.replaceState(null, "", `/admin/team/audit?event=${ID(3)}`);
    stubTeam({
      [`GET /v1/team/audit/events/${ID(3)}`]: [200, { event: event(3), renamed_tool_segments: {} }],
    });
    const user = userEvent.setup();
    renderTeam(<TeamAuditPage />);
    const panel = await screen.findByRole("dialog", { name: "Event 3: identity.member.removed" });
    await user.click(within(panel).getByRole("button", { name: "Copy link" }));
    expect(await navigator.clipboard.readText()).toBe(
      `${window.location.origin}/admin/team/audit?event=${ID(3)}`,
    );
    expect(within(panel).getByRole("status").textContent).toBe("Link to this event copied.");
  });

  it("says when a permalinked event is not in this log", async () => {
    window.history.replaceState(null, "", `/admin/team/audit?event=${ID(4)}`);
    stubTeam();
    renderTeam(<TeamAuditPage />);
    expect(await screen.findByText(/linked event could not be opened/)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Site log", () => {
  it("has the Workspace filter and column, and searches with it", async () => {
    const calls = stubApi({
      "GET /v1/site/users": [200, { users: [{ ...ME, siteRole: "admin" }] }],
      "GET /v1/site/teams": [200, { teams: [{ id: TEAM_B, slug: "fin", name: "Finance" }] }],
      "GET /v1/site/settings": [200, { requireTwoFactor: false, auditPiiRetentionHours: 12 }],
      "GET /v1/site/audit?limit=50": [
        200,
        { events: [event(10, { team_id: TEAM_B })], next_cursor: null },
      ],
      [`GET /v1/site/audit?limit=50&teamId=${TEAM_B}`]: [
        200,
        { events: [event(10, { team_id: TEAM_B })], next_cursor: null },
      ],
    });
    renderSite(<SiteAuditPage />);
    const g = await grid();
    expect(within(g).getByRole("columnheader", { name: "Workspace" })).toBeTruthy();
    expect(must(within(g).getAllByRole("row")[1]).textContent).toContain("Finance");
    const panel = await openRow(1);
    await userEvent.click(
      within(panel).getByRole("button", { name: "Filter by Workspace Finance" }),
    );
    await waitFor(() => expect(urls(calls)).toContain(`/v1/site/audit?limit=50&teamId=${TEAM_B}`));
    expect(screen.getByRole("button", { name: "Remove filter Workspace: Finance" })).toBeTruthy();
  });
});

describe("accessibility", () => {
  const RULES = {
    runOnly: { type: "tag" as const, values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    // No layout here: contrast is checked by the theme tests and the browser spec.
    rules: { "color-contrast": { enabled: false } },
  };

  it("has no axe violations with the list, and with an event open", async () => {
    stubTeam();
    const { container } = renderTeam(<TeamAuditPage />);
    await grid();
    const list = await axe.run(container, RULES);
    expect(list.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    const panel = await openRow(1);
    await act(async () => {});
    const open = await axe.run(panel, RULES);
    expect(open.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

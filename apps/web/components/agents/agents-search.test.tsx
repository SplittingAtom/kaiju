// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderTeam, stubApi } from "../admin/testing";
import { page, row } from "./roster-fixtures";
import { MEMBER, Page, ROSTER, rowOf, TEAM_ADMIN } from "./roster-testing";

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/agents");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TRIAGE = row({
  agentId: "t-1",
  kind: "team_owned",
  name: "Triage",
  slug: "triage",
  ownerName: "Bob",
  dangerous: true,
  updatedAt: "2026-11-01T10:00:00Z",
});
const WRITER = row({
  agentId: "w-1",
  name: "Writer",
  slug: "writer",
  description: "Drafts release notes.",
  ownerName: "Cy",
  status: "proposed",
  updateAvailable: true,
  currentVersion: 3,
  updatedAt: "2026-11-05T10:00:00Z",
  actions: { decide: true },
});
const ANALYST = row({
  agentId: "a-1",
  name: "Analyst",
  slug: "analyst",
  ownerName: "Ann",
  updatedAt: "2026-11-03T10:00:00Z",
});

/** The agents' names in the table's order. */
const order = () =>
  screen
    .getAllByRole("rowheader")
    .map((h) => h.textContent?.match(/^(Triage|Writer|Analyst)/)?.[0]);

/** The toolbar's live count of the agents shown. */
const count = () =>
  within(screen.getByRole("search", { name: "Search and sort agents" })).getByRole("status")
    .textContent;

const teamTab = async () => {
  stubApi({ [ROSTER("team")]: [200, page("team", [TRIAGE, WRITER, ANALYST])] });
  renderTeam(<Page search="tab=team" />, TEAM_ADMIN);
  await rowOf("Triage");
};

describe("roster search and sort (KOBE-1147)", () => {
  it("searches by name, description and owner, and says how many match", async () => {
    await teamTab();
    const region = screen.getByRole("search", { name: "Search and sort agents" });
    const box = within(region).getByRole("searchbox", { name: "Search" });
    await userEvent.type(box, "release");
    await waitFor(() => expect(order()).toEqual(["Writer"]));
    expect(count()).toBe("1 of 3 agents");
    await userEvent.clear(box);
    await userEvent.type(box, "bob");
    await waitFor(() => expect(order()).toEqual(["Triage"]));
  });

  it("sorts by name by default and by recently updated or owner on request", async () => {
    await teamTab();
    expect(order()).toEqual(["Analyst", "Triage", "Writer"]);
    const sort = screen.getByRole("combobox", { name: "Sort by" });
    await userEvent.selectOptions(sort, "Recently updated");
    expect(order()).toEqual(["Writer", "Analyst", "Triage"]);
    await userEvent.selectOptions(sort, "Owner");
    // Ann, Bob (team), Cy.
    expect(order()).toEqual(["Analyst", "Triage", "Writer"]);
  });

  it("filters by status, Dangerous and Update available, and clears", async () => {
    await teamTab();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Status" }), "Proposed");
    expect(order()).toEqual(["Writer"]);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Status" }), "Any status");
    await userEvent.click(screen.getByRole("checkbox", { name: "Dangerous only" }));
    expect(order()).toEqual(["Triage"]);
    await userEvent.click(screen.getByRole("checkbox", { name: "Update available only" }));
    expect(await screen.findByText("No agent matches.")).toBeTruthy();
    await userEvent.click(
      within(screen.getByRole("search", { name: "Search and sort agents" })).getByRole("button", {
        name: "Clear search and filters",
      }),
    );
    expect(order()).toEqual(["Analyst", "Triage", "Writer"]);
    expect(count()).toBe("3 agents");
  });

  it("remembers sort and filters per tab in this browser, not the search text", async () => {
    await teamTab();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sort by" }), "Status");
    await userEvent.click(screen.getByRole("checkbox", { name: "Dangerous only" }));
    await userEvent.type(screen.getByRole("searchbox", { name: "Search" }), "tri");
    cleanup();
    await teamTab();
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Sort by" }).value).toBe(
      "status",
    );
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Dangerous only" }).checked).toBe(
      true,
    );
    expect(screen.getByRole<HTMLInputElement>("searchbox", { name: "Search" }).value).toBe("");
    expect(order()).toEqual(["Triage"]);
  });

  it("offers no Owner sort on Personal and no toolbar on an empty roster", async () => {
    stubApi({
      [ROSTER("personal")]: [200, page("personal", [ANALYST])],
      [ROSTER("site")]: [200, page("site", [])],
    });
    renderTeam(<Page />, MEMBER);
    await rowOf("Analyst");
    const sort = screen.getByRole("combobox", { name: "Sort by" });
    expect(within(sort).queryByRole("option", { name: "Owner" })).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: "Site" }));
    expect(await screen.findByText("Nothing is on the site roster yet.")).toBeTruthy();
    expect(screen.queryByRole("search", { name: "Search and sort agents" })).toBeNull();
  });

  it("says the search covers the loaded agents while more pages wait", async () => {
    stubApi({ [ROSTER("team")]: [200, page("team", [TRIAGE], "c-2")] });
    renderTeam(<Page search="tab=team" />, MEMBER);
    await rowOf("Triage");
    expect(
      screen.getByText("Searches the agents loaded so far; Load more to include the rest."),
    ).toBeTruthy();
  });

  it("counts what the table shows with Proposed on, against the proposals", async () => {
    await teamTab();
    await userEvent.click(screen.getByRole("button", { name: /^Proposed/ }));
    expect(order()).toEqual(["Writer"]);
    expect(count()).toBe("1 agents");
    await userEvent.type(screen.getByRole("searchbox", { name: "Search" }), "zzz");
    expect(await screen.findByText("No agent matches.")).toBeTruthy();
    expect(screen.queryByText("No proposals are waiting.")).toBeNull();
    expect(count()).toBe("0 of 1 agents");
  });

  it("offers Clear in the toolbar whenever a search or filter hides agents", async () => {
    await teamTab();
    const region = screen.getByRole("search", { name: "Search and sort agents" });
    expect(within(region).queryByRole("button", { name: "Clear search and filters" })).toBeNull();
    await userEvent.click(screen.getByRole("checkbox", { name: "Dangerous only" }));
    expect(order()).toEqual(["Triage"]);
    await userEvent.click(
      within(region).getByRole("button", { name: "Clear search and filters" }),
    );
    expect(order()).toEqual(["Analyst", "Triage", "Writer"]);
    expect(within(region).queryByRole("button", { name: "Clear search and filters" })).toBeNull();
  });
});

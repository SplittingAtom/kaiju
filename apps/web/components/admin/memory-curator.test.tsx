// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SiteMemoryPage } from "./site/memory-page";
import { TeamMemoryPage } from "./team/memory-page";
import { answerConfirm, forbidNativeConfirm, renderSite, renderTeam, stubApi } from "./testing";

/**
 * KOBE-997 (LP-A): the curators' Memories list on the Workspace and Site console Memory pages,
 * list first: the heading counts the memories, its + ("Add to Workspace memories") and the empty
 * state's button open the add form in a side panel, and each row's Edit icon opens the memory's
 * edit form there; row actions are icons named after the memory.
 */
const ITEMS = "/v1/memory/semantic/items";
const list = (scope: string, extra = "") =>
  `GET ${ITEMS}?scope=${scope}&status=active${extra}&limit=100`;

let n = 0;
const item = (scope: string, statement: string, extra: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  scope,
  kind: "fact",
  status: "active",
  statement,
  tags: ["ops"],
  pinned: false,
  policy: false,
  as_of: null,
  owner_user_id: null,
  superseded_by: null,
  version: 1,
  created_at: "2026-11-12T09:00:00Z",
  updated_at: "2026-11-12T09:00:00Z",
  updated_by: null,
  ...extra,
});
const page = (scope: string, items: unknown[], usage: Record<string, number> = {}) =>
  [
    200,
    { scope, items, next_cursor: null, usage: { count: items.length, max: 1000, ...usage } },
  ] as const;

const WS = item("team", "Invoices are approved by the finance lead.");
const SITE = item("site", "The wiki lives on the intranet.");
const CURATOR = ["team.memory.curate"];

const teamRoutes = (items: unknown[]) => ({
  [list("team")]: page("team", items),
  [list("site")]: page("site", []),
  [list("site", "&policy=true")]: page("site", []),
});

async function noAxeViolations(container: HTMLElement) {
  const result = await axe.run(container, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    rules: { "color-contrast": { enabled: false } },
  });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Curators' Memories list (KOBE-997)", () => {
  it("adds a Workspace memory from the + panel and returns focus to the +", async () => {
    const saved = item("team", "Deploys are on Tuesdays.");
    const calls = stubApi({
      ...teamRoutes([WS]),
      [`POST ${ITEMS}`]: [201, saved],
    });
    const { container } = renderTeam(<TeamMemoryPage />, { permissions: CURATOR });
    await screen.findByRole("list", { name: "Workspace memories" });
    expect(screen.getByRole("heading", { name: "Workspace memories (1)" })).toBeTruthy();
    // List first: no add form on the page until the + opens it.
    expect(screen.queryByRole("form", { name: "Add to Workspace memories" })).toBeNull();
    await noAxeViolations(container);
    const add = screen.getByRole("button", { name: "Add to Workspace memories" });
    await userEvent.click(add);
    const panel = await screen.findByRole("dialog", { name: "Add to Workspace memories" });
    const form = within(panel).getByRole("form", { name: "Add to Workspace memories" });
    await userEvent.type(within(form).getByLabelText("New memory"), "Deploys are on Tuesdays.");
    await userEvent.click(within(form).getByRole("button", { name: "Save memory" }));
    expect(await screen.findByText("Memory saved.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(add));
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toMatchObject({
      scope: "team",
      statement: "Deploys are on Tuesdays.",
    });
    expect(screen.getByRole("heading", { name: "Workspace memories (2)" })).toBeTruthy();
  });

  it("shows a refused add inside the panel", async () => {
    stubApi({
      ...teamRoutes([WS]),
      [`POST ${ITEMS}`]: [
        422,
        { code: "memory_secret", message: "Looks like a secret.", details: { checks: {} } },
      ],
    });
    renderTeam(<TeamMemoryPage />, { permissions: CURATOR });
    await screen.findByRole("list", { name: "Workspace memories" });
    await userEvent.click(screen.getByRole("button", { name: "Add to Workspace memories" }));
    const panel = await screen.findByRole("dialog", { name: "Add to Workspace memories" });
    await userEvent.type(within(panel).getByLabelText("New memory"), "The key is hunter2");
    await userEvent.click(within(panel).getByRole("button", { name: "Save memory" }));
    await waitFor(() => expect(within(panel).getByText(/secret/i)).toBeTruthy());
    expect(screen.getByRole("dialog", { name: "Add to Workspace memories" })).toBeTruthy();
  });

  it("offers the add button in an empty list", async () => {
    stubApi(teamRoutes([]));
    const { container } = renderTeam(<TeamMemoryPage />, { permissions: CURATOR });
    await screen.findByText("No memories match.");
    expect(screen.getByRole("heading", { name: "Workspace memories (0)" })).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Add to Workspace memories" });
    expect(buttons).toHaveLength(2);
    await noAxeViolations(container);
    await userEvent.click(buttons[1] as HTMLElement);
    expect(await screen.findByRole("dialog", { name: "Add to Workspace memories" })).toBeTruthy();
  });

  it("gives readers no + and no add button", async () => {
    stubApi(teamRoutes([]));
    renderTeam(<TeamMemoryPage />, { role: "member", permissions: [] });
    await screen.findByText("No memories match.");
    expect(screen.queryByRole("button", { name: "Add to Workspace memories" })).toBeNull();
  });

  it("edits a memory in the panel from the row's Edit icon", async () => {
    const edited = { ...WS, statement: "Invoices are approved by the CFO.", version: 2 };
    const calls = stubApi({
      ...teamRoutes([WS]),
      [`PATCH ${ITEMS}/team/${WS.id}`]: [200, edited],
    });
    renderTeam(<TeamMemoryPage />, { permissions: CURATOR });
    const ws = await screen.findByRole("list", { name: "Workspace memories" });
    const row = within(ws).getByRole("listitem");
    const edit = within(row).getByRole("button", { name: `Edit: ${WS.statement}` });
    expect(edit.getAttribute("data-slot")).toBe("console-icon-button");
    await userEvent.click(edit);
    const panel = await screen.findByRole("dialog", { name: "Edit memory" });
    // Edited in the panel, not in the row.
    expect(within(row).queryByRole("form")).toBeNull();
    const box = within(panel).getByLabelText("Memory text");
    await userEvent.clear(box);
    await userEvent.type(box, "Invoices are approved by the CFO.");
    await userEvent.click(within(panel).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Memory saved.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(ws).getByText("Invoices are approved by the CFO.")).toBeTruthy();
    const patch = calls.find((c) => c.method === "PATCH");
    expect(JSON.parse(String(patch?.body))).toEqual({
      expected_version: 1,
      statement: "Invoices are approved by the CFO.",
    });
  });

  it("asks before Cancel drops an edit in the panel", async () => {
    stubApi(teamRoutes([WS]));
    renderTeam(<TeamMemoryPage />, { permissions: CURATOR });
    await userEvent.click(await screen.findByRole("button", { name: `Edit: ${WS.statement}` }));
    const panel = await screen.findByRole("dialog", { name: "Edit memory" });
    await userEvent.type(within(panel).getByLabelText("Memory text"), " Changed.");
    await userEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
    await answerConfirm(/Discard your changes/, "Keep editing");
    expect(screen.getByRole("dialog", { name: "Edit memory" })).toBeTruthy();
    await userEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
    await answerConfirm(/Discard your changes/, "Discard and close");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows the count once, in the heading", async () => {
    stubApi(teamRoutes([WS]));
    renderTeam(<TeamMemoryPage />, { permissions: CURATOR });
    expect(await screen.findByRole("heading", { name: "Workspace memories (1)" })).toBeTruthy();
    expect(screen.getByText("1 memory shown.").className).toContain("sr-only");
  });

  it("names every row icon after the memory; Archive is a danger icon", async () => {
    stubApi({
      "GET /v1/me/teams": [200, { activeTeamId: null, lastTeamId: null, teams: [] }],
      [list("site")]: page("site", [SITE]),
    });
    const { container } = renderSite(<SiteMemoryPage />, "admin");
    const site = await screen.findByRole("list", { name: "Site memories" });
    expect(screen.getByRole("heading", { name: "Site memories (1)" })).toBeTruthy();
    for (const action of ["Edit", "Pin", "Policy", "Archive"]) {
      const button = within(site).getByRole("button", { name: `${action}: ${SITE.statement}` });
      expect(button.getAttribute("data-slot")).toBe("console-icon-button");
    }
    expect(
      within(site)
        .getByRole("button", { name: `Archive: ${SITE.statement}` })
        .getAttribute("data-variant"),
    ).toBe("danger");
    await noAxeViolations(container);
    await userEvent.click(screen.getByRole("button", { name: "Add to Site memories" }));
    const panel = await screen.findByRole("dialog", { name: "Add to Site memories" });
    expect(within(panel).getByRole("checkbox", { name: /Policy/ })).toBeTruthy();
  });
});

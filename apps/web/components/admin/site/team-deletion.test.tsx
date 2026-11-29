// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDeletion } from "../../../lib/admin/api/site/team-deletion";
import { must } from "../../../lib/testing/must";
import { forbidNativeConfirm, ME, renderSite, stubApi } from "../testing";
import { TeamsPage } from "./teams-page";

/**
 * KOBE-791 (spec delete-workspace §5.3, §5.15): Site console › Teams: the state column and the
 * Deleted filter, Delete workspace… for the people the approval rule allows, the dialog's summary
 * with blockers, what is kept, what Kaiju cannot delete (`kaiju backup`), the people left with no
 * workspace, the end date, a required reason and the slug; approve, deny and cancel offered only
 * as the server's `actions` say; no deactivation option anywhere.
 */
const USERS = { users: [] };
const ENDS = "2026-12-29T10:00:00.000Z";

const TEAMS = {
  teams: [
    { id: "t-1", slug: "fin", name: "Finance", createdAt: "2026-10-01T10:00:00Z", state: "active" },
    {
      id: "t-2",
      slug: "ops",
      name: "Ops",
      createdAt: "2026-10-01T10:00:00Z",
      state: "active",
      deletionRequested: true,
    },
    {
      id: "t-3",
      slug: "old",
      name: "Old",
      createdAt: "2026-10-01T10:00:00Z",
      state: "pending_deletion",
      deletionRequested: true,
      deleteAfter: ENDS,
    },
    {
      id: "t-4",
      slug: "deleted-0123",
      name: "Gone",
      createdAt: "2026-09-01T10:00:00Z",
      state: "deleted",
      deletedAt: "2026-11-01T10:00:00Z",
    },
  ],
};

const NONE = {
  request: false,
  approve: false,
  deny: false,
  withdraw: false,
  cancel: false,
  confirm: false,
};

function deletion(over: Partial<WorkspaceDeletion> = {}): WorkspaceDeletion {
  return {
    teamId: "t-1",
    slug: "fin",
    name: "Finance",
    state: "active",
    rule: "two_admins",
    blockers: [],
    summary: {
      members: 3,
      leftWithoutWorkspace: [{ id: "u-ann", name: "Ann", email: "ann@x.io" }],
      threads: 12,
      projects: 2,
      files: 5,
      bytes: 2048,
      agents: 1,
      skills: 4,
      schedules: 1,
      connectors: 2,
    },
    grace: { days: 30, seconds: 30 * 86_400, endsAt: ENDS },
    request: null,
    approval: null,
    actions: { ...NONE, request: true },
    ...over,
  };
}

const settings = (rule: "two_admins" | "owner_only") =>
  [200, { requireTwoFactor: false, workspaceDeletionRule: rule }] as const;

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Teams: state column and Deleted filter", () => {
  it("shows each Workspace's state and lists deleted ones only under Deleted", async () => {
    stubApi({
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/users": [200, USERS],
      "GET /v1/site/settings": settings("two_admins"),
    });
    renderSite(<TeamsPage />);
    const table = await screen.findByRole("table");
    const row = (name: string) =>
      must(within(table).getByRole("rowheader", { name }).closest("tr"));
    expect(row("Finance").textContent).toMatch(/Active/);
    expect(row("Ops").textContent).toMatch(/Deletion requested/);
    expect(row("Old").textContent).toMatch(/Pending deletion until/);
    expect(within(table).queryByRole("rowheader", { name: "Gone" })).toBeNull();

    await userEvent.selectOptions(screen.getByLabelText("Show"), "deleted");
    const deleted = await screen.findByRole("table");
    expect(
      within(deleted).getByRole("rowheader", { name: "Gone" }).closest("tr")?.textContent,
    ).toMatch(/Deleted/);
    expect(within(deleted).queryByRole("rowheader", { name: "Finance" })).toBeNull();
    // A tombstone offers nothing to change.
    expect(screen.queryByRole("button", { name: "Rename Gone" })).toBeNull();
  });
});

describe("Delete workspace… only for the people the rule allows (ac-3)", () => {
  it("is offered to a Site admin under two_admins, only on active Workspaces without a request", async () => {
    stubApi({
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/users": [200, USERS],
      "GET /v1/site/settings": settings("two_admins"),
    });
    renderSite(<TeamsPage />, "admin");
    expect(await screen.findByRole("button", { name: "Delete workspace… Finance" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete workspace… Ops" })).toBeNull();
    expect(screen.getByRole("button", { name: "Deletion of Ops" })).toBeTruthy();
  });

  it("is hidden from Site admins under owner_only and shown to the Site owner", async () => {
    stubApi({
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/users": [200, USERS],
      "GET /v1/site/settings": settings("owner_only"),
    });
    renderSite(<TeamsPage />, "admin");
    await screen.findByRole("table");
    expect(screen.queryByRole("button", { name: /Delete workspace/ })).toBeNull();
    cleanup();
    renderSite(<TeamsPage />, "owner");
    expect(await screen.findByRole("button", { name: "Delete workspace… Finance" })).toBeTruthy();
  });
});

describe("the Delete dialog (ac-1, ac-2)", () => {
  it("shows the summary and asks for a reason and the slug, with no deactivation option", async () => {
    const calls = stubApi({
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/users": [200, USERS],
      "GET /v1/site/settings": settings("two_admins"),
      "GET /v1/site/teams/t-1/deletion": [200, { deletion: deletion() }],
      "POST /v1/site/teams/t-1/deletion": [
        201,
        {
          deletion: deletion({
            request: {
              requestedBy: { id: ME.id, name: ME.name },
              requestedAt: "2026-11-29T10:00:00Z",
              reason: "The project ended last month.",
            },
            actions: { ...NONE, withdraw: true },
          }),
        },
      ],
    });
    renderSite(<TeamsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Delete workspace… Finance" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Finance?" });
    await within(dialog).findByText(/3 members \(1 in no other workspace\)/);
    const text = dialog.textContent ?? "";
    expect(text).toMatch(/12 conversations/);
    expect(text).toMatch(/5 files in storage \(2 KB\)/);
    expect(text).toMatch(/2 connectors enabled/);
    expect(text).toMatch(/audit log/);
    expect(text).toMatch(/Backups and versioned copies/);
    expect(within(dialog).getByText("kaiju backup").tagName).toBe("CODE");
    expect(within(dialog).getByRole("link", { name: "Backup and restore" })).toBeTruthy();
    expect(text).toMatch(/Ann/);
    expect(text).toMatch(/accounts stay active/);
    expect(text).toMatch(/read-only for 30 days/);
    expect(dialog.querySelector(`time[datetime="${ENDS}"]`)).toBeTruthy();
    // No way to deactivate anyone: no checkbox, no such control.
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /deactivat/i })).toBeNull();

    const ask = within(dialog).getByRole("button", { name: "Ask to delete" });
    expect((ask as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText(/Reason/), "The project ended last month.");
    expect((ask as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText(/slug to confirm/), "fi");
    expect((ask as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText(/slug to confirm/), "n");
    await userEvent.click(ask);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const post = must(calls.find((c) => c.method === "POST"));
    expect(JSON.parse(String(post.body))).toEqual({
      reason: "The project ended last month.",
      slug: "fin",
    });
  });

  it("lists blockers with links and offers no request while one stands", async () => {
    stubApi({
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/users": [200, USERS],
      "GET /v1/site/settings": settings("two_admins"),
      "GET /v1/site/teams/t-1/deletion": [
        200,
        { deletion: deletion({ blockers: ["legal_hold", "last_workspace"] }) },
      ],
    });
    renderSite(<TeamsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Delete workspace… Finance" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Finance?" });
    expect(
      (await within(dialog).findByRole("link", { name: "Open Legal hold" })).getAttribute("href"),
    ).toBe("/admin/site/legal-hold");
    expect(within(dialog).getByText(/last workspace of the site/)).toBeTruthy();
    expect(
      (within(dialog).getByRole("button", { name: "Ask to delete" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("the deletion panel: approve, deny, cancel (ac-1, ac-3)", () => {
  const requested = deletion({
    teamId: "t-2",
    slug: "ops",
    name: "Ops",
    request: {
      requestedBy: { id: "u-abe", name: "Abe" },
      requestedAt: "2026-11-29T10:00:00Z",
      reason: "The project ended last month.",
    },
    actions: { ...NONE, approve: true, deny: true },
  });

  it("approves with the summary recomputed and the slug typed again", async () => {
    const calls = stubApi({
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/users": [200, USERS],
      "GET /v1/site/settings": settings("two_admins"),
      "GET /v1/site/teams/t-2/deletion": [200, { deletion: requested }],
      "POST /v1/site/teams/t-2/deletion/approve": [
        200,
        {
          deletion: deletion({
            teamId: "t-2",
            state: "pending_deletion",
            approval: {
              requestedBy: { id: "u-abe", name: "Abe" },
              requestedAt: "2026-11-29T10:00:00Z",
              reason: "The project ended last month.",
              approvedBy: { id: ME.id, name: ME.name },
              approvedAt: "2026-11-29T11:00:00Z",
              selfApproved: false,
              deleteAfter: ENDS,
              confirmedBy: null,
              confirmedAt: null,
            },
            actions: { ...NONE, cancel: true },
          }),
        },
      ],
    });
    renderSite(<TeamsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Deletion of Ops" }));
    const panel = await screen.findByRole("region", { name: "Deletion of Ops" });
    await within(panel).findByText(/Deletion requested/);
    expect(panel.textContent).toMatch(/The project ended last month/);
    expect(within(panel).queryByRole("button", { name: "Withdraw request" })).toBeNull();
    expect(within(panel).getByRole("button", { name: "Deny" })).toBeTruthy();
    await userEvent.click(within(panel).getByRole("button", { name: "Approve deletion…" }));
    const dialog = await screen.findByRole("dialog", { name: "Approve the deletion of Ops?" });
    await within(dialog).findByText(/3 members/);
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    const approve = within(dialog).getByRole("button", { name: "Approve deletion" });
    expect((approve as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText(/slug to confirm/), "ops");
    await userEvent.click(approve);
    await screen.findByText(/Ops is now read-only and will be deleted on/);
    const post = must(calls.find((c) => c.url.endsWith("/approve")));
    expect(JSON.parse(String(post.body))).toEqual({ slug: "ops" });
  });

  it("shows a blocker instead of the slug field when one stands at approval (review M1)", async () => {
    stubApi({
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/users": [200, USERS],
      "GET /v1/site/settings": settings("two_admins"),
      "GET /v1/site/teams/t-2/deletion": [
        200,
        { deletion: { ...requested, blockers: ["legal_hold"] } },
      ],
    });
    renderSite(<TeamsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Deletion of Ops" }));
    const panel = await screen.findByRole("region", { name: "Deletion of Ops" });
    await userEvent.click(await within(panel).findByRole("button", { name: "Approve deletion…" }));
    const dialog = await screen.findByRole("dialog", { name: "Approve the deletion of Ops?" });
    expect(await within(dialog).findByRole("link", { name: "Open Legal hold" })).toBeTruthy();
    expect(within(dialog).queryByLabelText(/slug to confirm/)).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Approve deletion" })).toBeNull();
  });

  it("says when the requester may no longer ask (review L1)", async () => {
    stubApi({
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/users": [200, USERS],
      "GET /v1/site/settings": settings("two_admins"),
      "GET /v1/site/teams/t-2/deletion": [
        200,
        {
          deletion: {
            ...requested,
            request: { ...requested.request, requesterMayAct: false },
            actions: { ...NONE, deny: true },
          },
        },
      ],
    });
    renderSite(<TeamsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Deletion of Ops" }));
    const panel = await screen.findByRole("region", { name: "Deletion of Ops" });
    expect(await within(panel).findByText(/can no longer ask for this deletion/)).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "Approve deletion…" })).toBeNull();
  });

  it("shows only the actions the server allows: a viewer the rule excludes gets none", async () => {
    stubApi({
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/users": [200, USERS],
      "GET /v1/site/settings": settings("owner_only"),
      "GET /v1/site/teams/t-2/deletion": [
        200,
        { deletion: { ...requested, rule: "owner_only", actions: NONE } },
      ],
    });
    renderSite(<TeamsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Deletion of Ops" }));
    const panel = await screen.findByRole("region", { name: "Deletion of Ops" });
    await within(panel).findByText(/Approval rule: Site owner only/);
    expect(within(panel).queryByRole("button")).toBeNull();
  });

  it("cancels a pending deletion with a reason", async () => {
    const pending = deletion({
      teamId: "t-3",
      slug: "old",
      name: "Old",
      state: "pending_deletion",
      approval: {
        requestedBy: { id: "u-abe", name: "Abe" },
        requestedAt: "2026-11-29T10:00:00Z",
        reason: "The project ended last month.",
        approvedBy: { id: "u-owner", name: "Olive" },
        approvedAt: "2026-11-29T11:00:00Z",
        selfApproved: false,
        deleteAfter: ENDS,
        confirmedBy: null,
        confirmedAt: null,
        confirmationNeeded: false,
      },
      actions: { ...NONE, cancel: true },
    });
    const calls = stubApi({
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/users": [200, USERS],
      "GET /v1/site/settings": settings("two_admins"),
      "GET /v1/site/teams/t-3/deletion": [200, { deletion: pending }],
      "POST /v1/site/teams/t-3/deletion/cancel": [
        200,
        { deletion: deletion({ teamId: "t-3", slug: "old", name: "Old" }) },
      ],
    });
    renderSite(<TeamsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Deletion of Old" }));
    const panel = await screen.findByRole("region", { name: "Deletion of Old" });
    await within(panel).findByText(/Pending deletion/);
    await userEvent.click(within(panel).getByRole("button", { name: "Cancel deletion…" }));
    const dialog = await screen.findByRole("dialog", { name: "Cancel the deletion of Old?" });
    const cancel = within(dialog).getByRole("button", { name: "Cancel deletion" });
    expect((cancel as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText(/Reason/), "We still need this workspace.");
    await userEvent.click(cancel);
    await screen.findByText(/The deletion of Old was cancelled/);
    const post = must(calls.find((c) => c.url.endsWith("/cancel")));
    expect(JSON.parse(String(post.body))).toEqual({ reason: "We still need this workspace." });
  });
});

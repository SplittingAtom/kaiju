// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../lib/testing/must";
import { SiteInvitesPage } from "./site/invites-page";
import { IsolationPage } from "./site/isolation-page";
import { RolesPage } from "./site/roles-page";
import { SettingsPage } from "./site/settings-page";
import { TeamsPage } from "./site/teams-page";
import { UsersPage } from "./site/users-page";
import { forbidNativeConfirm, ME, answerConfirm, renderSite, stubApi, summary } from "./testing";

/** KOBE-997: the grant's form opens in a side panel from the list's +. */
async function openForm(name: string): Promise<HTMLElement> {
  const [add] = await screen.findAllByRole("button", { name });
  await userEvent.click(must(add));
  return screen.findByRole("form", { name });
}

const user = (id: string, name: string, siteRole: string, deactivatedAt: string | null = null) => ({
  id,
  name,
  email: `${id}@x.io`,
  siteRole,
  twoFactorEnabled: false,
  deactivatedAt,
  createdAt: "2026-10-01T10:00:00.000Z",
});
const USERS = {
  users: [
    user(ME.id, ME.name, "admin"),
    user("u-owner", "Olive", "owner"),
    user("u-admin", "Abe", "admin"),
    user("u-bob", "Bob", "user"),
    user("u-gone", "Gus", "user", "2026-10-01T11:00:00.000Z"),
  ],
};
const forbidden = [
  403,
  { code: "forbidden", message: "You don't have permission to do that." },
] as const;

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Users", () => {
  // The providers list decides whether the Single sign-on action shows (404 while SSO is off).
  const userCalls = (calls: Parameters<typeof summary>[0]) =>
    summary(calls).filter((c) => c !== "GET /v1/site/sso/providers");
  // The sign-in protection notices (KOBE-812) load with the page; here nothing is throttled
  // (their cases are in site/users-page.test.tsx).
  const PROTECTION = "GET /v1/site/users/sign-in-protection";
  const stubUsers = (routes: Parameters<typeof stubApi>[0]) =>
    stubApi({ [PROTECTION]: [200, { throttled: [], unknownClientIp: null }], ...routes });
  const LOADED = ["GET /v1/site/users", PROTECTION];

  it("lists users and offers only the deactivations the server allows an Admin", async () => {
    const calls = stubUsers({ "GET /v1/site/users": [200, USERS] });
    renderSite(<UsersPage />, "admin");
    await screen.findByRole("table");
    expect(userCalls(calls)).toEqual(LOADED);
    expect(screen.getByRole("button", { name: "Deactivate Bob" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reactivate Gus" })).toBeTruthy();
    // Not yourself, not the Owner, and (as an Admin) not another Admin.
    expect(screen.queryByRole("button", { name: /Ada/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Olive/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Abe/ })).toBeNull();
  });

  it("lets the Owner act on Admins", async () => {
    stubUsers({
      "GET /v1/site/users": [
        200,
        { users: [user(ME.id, ME.name, "owner"), user("u-admin", "Abe", "admin")] },
      ],
    });
    renderSite(<UsersPage />, "owner");
    expect(await screen.findByRole("button", { name: "Deactivate Abe" })).toBeTruthy();
  });

  it("deactivates, reports orphaned teams and failed steps, and reloads", async () => {
    const calls = stubUsers({
      "GET /v1/site/users": [200, USERS],
      "POST /v1/site/users/u-bob/deactivate": [
        200,
        {
          user_id: "u-bob",
          deactivated: true,
          teamsWithoutActiveAdmin: [{ id: "t", slug: "fin", name: "Finance" }],
          incompleteSteps: ["sandboxes"],
        },
      ],
    });
    renderSite(<UsersPage />);
    const deactivate = await screen.findByRole("button", { name: "Deactivate Bob" });
    await userEvent.click(deactivate);
    expect(userCalls(calls)).toEqual(LOADED);
    const asked = await answerConfirm("Deactivate Bob?", "Deactivate");
    expect(asked).toMatch(/Every session ends now/);
    const status = await screen.findByText(/Bob is deactivated/);
    expect(status.textContent).toMatch(/no active team admin: Finance/);
    expect(status.textContent).toMatch(/sandboxes/);
    await waitFor(() =>
      expect(userCalls(calls)).toEqual([
        ...LOADED,
        "POST /v1/site/users/u-bob/deactivate",
        "GET /v1/site/users",
      ]),
    );
    // The button was disabled while the change ran: focus comes back to it, not the page top.
    await waitFor(() => expect(document.activeElement).toBe(deactivate));
  });

  it("does nothing when the confirmation is declined, and returns focus to the button", async () => {
    const calls = stubUsers({ "GET /v1/site/users": [200, USERS] });
    renderSite(<UsersPage />);
    const button = await screen.findByRole("button", { name: "Deactivate Bob" });
    await userEvent.click(button);
    await answerConfirm("Deactivate Bob?", "Cancel");
    expect(userCalls(calls)).toEqual(LOADED);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("offers Purge memories only for deactivated users, needs the typed email and reports what is left (KOBE-386)", async () => {
    const calls = stubUsers({
      "GET /v1/site/users": [200, USERS],
      "POST /v1/site/users/u-gone/portable-memory/purge": [
        200,
        { user_id: "u-gone", purged: 3, kept: 1, remaining: 2 },
      ],
    });
    renderSite(<UsersPage />);
    const purge = await screen.findByRole("button", { name: "Purge memories Gus" });
    expect(screen.queryByRole("button", { name: "Purge memories Bob" })).toBeNull();
    await userEvent.click(purge);
    await answerConfirm("Purge Gus's personal memories?", "Cancel");
    expect(userCalls(calls)).toEqual(LOADED);
    await userEvent.click(purge);
    const dialog = await screen.findByRole("alertdialog", {
      name: "Purge Gus's personal memories?",
    });
    expect(dialog.textContent).toMatch(/won't bring these back/);
    const go = within(dialog).getByRole("button", { name: "Purge memories" });
    expect((go as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(
      within(dialog).getByLabelText(/Type u-gone@x.io to confirm/),
      "u-gone@x.io",
    );
    await userEvent.click(go);
    const status = await screen.findByText(/Purged 3 of Gus's memories/);
    expect(status.textContent).toMatch(/1 stay: a run in a workspace under legal hold/);
    expect(status.textContent).toMatch(/2 are left; choose Purge memories again/);
    const sent = calls.find((c) => c.url.endsWith("/portable-memory/purge"));
    expect(JSON.parse(String(sent?.body))).toEqual({ confirmEmail: "u-gone@x.io" });
  });

  it("asks before reactivating", async () => {
    const calls = stubUsers({
      "GET /v1/site/users": [200, USERS],
      "POST /v1/site/users/u-gone/reactivate": [200, { user_id: "u-gone", deactivated: false }],
    });
    renderSite(<UsersPage />);
    const reactivate = await screen.findByRole("button", { name: "Reactivate Gus" });
    await userEvent.click(reactivate);
    await answerConfirm("Reactivate Gus?", "Cancel");
    expect(userCalls(calls)).toEqual(LOADED);
    await userEvent.click(reactivate);
    expect(await answerConfirm("Reactivate Gus?", "Reactivate")).toMatch(/sign in again/);
    await screen.findByText("Gus can sign in again.");
    expect(userCalls(calls)).toContain("POST /v1/site/users/u-gone/reactivate");
  });

  it("renders a 403 from the API as the answer, whatever the UI showed", async () => {
    stubUsers({ "GET /v1/site/users": forbidden });
    renderSite(<UsersPage />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/don't have permission/);
    expect(alert.textContent).toMatch(/access may have changed/);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows the server's refusal of a change", async () => {
    stubUsers({
      "GET /v1/site/users": [200, USERS],
      "POST /v1/site/users/u-bob/deactivate": [
        404,
        { code: "user_not_found", message: "No Kaiju user with that id." },
      ],
    });
    renderSite(<UsersPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Deactivate Bob" }));
    await answerConfirm("Deactivate Bob?", "Deactivate");
    expect((await screen.findByRole("alert")).textContent).toMatch(/No Kaiju user with that id/);
  });
  it("shows a user's single sign-on links, expects a link and unlinks (KOBE-630)", async () => {
    const provider = {
      id: "p-1",
      slug: "corp",
      displayName: "Contoso",
      kind: "entra",
      issuer: "https://login.microsoftonline.com/t/v2.0",
      tenantId: "t",
      clientId: "c",
      subjectClaim: "oid",
      accessClaim: "roles",
      mfaRule: { amrAny: [], acrAny: [], acrsAny: [] },
      allowedEmailDomains: ["x.io"],
      jitProvisioning: true,
      maxSessionHours: null,
    };
    const links = {
      links: [
        {
          providerId: "p-1",
          providerName: "Contoso",
          linkedVia: "local_proof",
          emailAtLink: "u-bob@x.io",
          linkedAt: "2026-11-01T10:00:00.000Z",
          lastSignInAt: null,
        },
      ],
      expectations: [],
    };
    const calls = stubUsers({
      "GET /v1/site/users": [200, USERS],
      "GET /v1/site/sso/providers": [200, { providers: [provider] }],
      "GET /v1/site/sso/users/u-bob/links": [200, links],
      "DELETE /v1/site/sso/users/u-bob/links/p-1": [200, { unlinked: true, sessionsEnded: 1 }],
      "PUT /v1/site/sso/users/u-bob/link-expectations/p-1": [
        200,
        {
          expectation: {
            providerId: "p-1",
            providerName: "Contoso",
            createdAt: "2026-11-12T10:00:00.000Z",
            expiresAt: "2026-11-26T10:00:00.000Z",
          },
        },
      ],
    });
    renderSite(<UsersPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Single sign-on Bob" }));
    expect(await screen.findByText(/Linked by you/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Unlink Contoso" }));
    await answerConfirm("Unlink Bob from Contoso?", "Unlink");
    await screen.findByText("Unlinked from Contoso.");
    expect(summary(calls)).toContain("DELETE /v1/site/sso/users/u-bob/links/p-1");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /Provider/ }), "p-1");
    await userEvent.click(screen.getByRole("button", { name: "Expect SSO link" }));
    await screen.findByText(/next sign-in with Contoso links automatically/);
    expect(summary(calls)).toContain("PUT /v1/site/sso/users/u-bob/link-expectations/p-1");
  });
});

describe("Invitations", () => {
  const INVITES = {
    invitations: [
      {
        id: "i-1",
        email: "new@x.io",
        invitedBy: { id: ME.id, name: ME.name },
        createdAt: "2026-10-01T10:00:00Z",
        expiresAt: "2026-10-04T10:00:00Z",
        status: "pending",
      },
    ],
  };

  it("invites by email and warns when the email couldn't be sent", async () => {
    const calls = stubApi({
      "GET /v1/site/invites": [200, INVITES],
      "POST /v1/site/invites": [
        201,
        { invitation: { id: "i-2", email: "b@x.io", expiresAt: "" }, emailSent: false },
      ],
    });
    renderSite(<SiteInvitesPage />);
    await screen.findByRole("table");
    expect(screen.getByRole("heading", { name: "Open invitations (1)" })).toBeTruthy();
    const add = screen.getByRole("button", { name: "Invite someone" });
    await userEvent.click(add);
    const panel = await screen.findByRole("dialog", { name: "Invite someone" });
    await userEvent.type(within(panel).getByLabelText("Email address"), "b@x.io");
    await userEvent.click(within(panel).getByRole("button", { name: "Send invitation" }));
    expect((await screen.findByText(/could not be sent/)).textContent).toMatch(/b@x\.io/);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(add);
    // Announced in the page's live region once the panel has gone (KOBE-997 review).
    expect(screen.getByRole("status").textContent).toMatch(/could not be sent/);
    // A draft abandoned with Escape is not offered again.
    await userEvent.click(add);
    const again = await screen.findByRole("dialog", { name: "Invite someone" });
    const field = within(again).getByLabelText("Email address");
    expect(document.activeElement).toBe(field);
    await userEvent.type(field, "x@y.io");
    await userEvent.keyboard("{Escape}");
    await answerConfirm("Discard your changes?", "Discard and close");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(add);
    expect(
      (
        within(await screen.findByRole("dialog")).getByLabelText(
          "Email address",
        ) as HTMLInputElement
      ).value,
    ).toBe("");
    const post = must(calls.find((c) => c.method === "POST"));
    expect(JSON.parse(String(post.body))).toEqual({ email: "b@x.io" });
  });

  it("resends and revokes", async () => {
    const calls = stubApi({
      "GET /v1/site/invites": [200, INVITES],
      "POST /v1/site/invites/i-1/resend": [
        200,
        { invitation: { id: "i-1", email: "new@x.io", expiresAt: "" }, emailSent: true },
      ],
      "DELETE /v1/site/invites/i-1": [204],
    });
    renderSite(<SiteInvitesPage />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Resend the invitation to new@x.io" }),
    );
    await screen.findByText("Invitation sent to new@x.io.");
    await userEvent.click(
      screen.getByRole("button", { name: "Revoke the invitation to new@x.io" }),
    );
    await answerConfirm("Revoke the invitation to new@x.io?", "Cancel");
    expect(summary(calls)).not.toContain("DELETE /v1/site/invites/i-1");
    await userEvent.click(
      screen.getByRole("button", { name: "Revoke the invitation to new@x.io" }),
    );
    expect(await answerConfirm("Revoke the invitation to new@x.io?", "Revoke")).toMatch(
      /link stops working/,
    );
    await screen.findByText("Revoked the invitation to new@x.io.");
    expect(summary(calls)).toContain("POST /v1/site/invites/i-1/resend");
    expect(summary(calls)).toContain("DELETE /v1/site/invites/i-1");
  });

  it("shows user_exists from the server", async () => {
    stubApi({
      "GET /v1/site/invites": [200, { invitations: [] }],
      "POST /v1/site/invites": [
        409,
        { code: "user_exists", message: "That address already has a Kaiju account." },
      ],
    });
    renderSite(<SiteInvitesPage />);
    await screen.findByText("No open invitations.");
    // LP-3: the empty state's own button opens the panel; the error shows inside it.
    const buttons = screen.getAllByRole("button", { name: "Invite someone" });
    expect(buttons).toHaveLength(2);
    await userEvent.click(must(buttons[1]));
    const panel = await screen.findByRole("dialog", { name: "Invite someone" });
    await userEvent.type(within(panel).getByLabelText("Email address"), "b@x.io");
    await userEvent.click(within(panel).getByRole("button", { name: "Send invitation" }));
    expect((await within(panel).findByRole("alert")).textContent).toMatch(
      /already has a Kaiju account/,
    );
  });
});

describe("Site roles", () => {
  const ROLES = {
    roles: [
      { userId: ME.id, name: ME.name, email: ME.email, role: "owner" },
      { userId: "u-admin", name: "Abe", email: "abe@x.io", role: "admin" },
    ],
  };

  it("is read-only for Admins, who still give Skill reviewer (KOBE-331)", async () => {
    stubApi({
      "GET /v1/site/roles": [200, ROLES],
      "GET /v1/site/users": [200, USERS],
      "GET /v1/site/roles/grants": [200, { grants: [] }],
    });
    renderSite(<RolesPage />, "admin");
    await screen.findByRole("table");
    expect(screen.getByText(/Only the Owner grants or revokes Admin/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Owner and Admins (2)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Grant Admin" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Revoke Admin/ })).toBeNull();
    // Admins still give Skill reviewer and (KOBE-380) Site memory steward.
    expect((await screen.findAllByRole("button", { name: "Give Skill reviewer" })).length).toBe(2);
    expect(screen.getAllByRole("button", { name: "Give Site memory steward" }).length).toBe(2);
    expect(screen.queryByRole("form", { name: "Transfer ownership" })).toBeNull();
  });

  it("lets the Owner grant and revoke Admin", async () => {
    const calls = stubApi({
      "GET /v1/site/roles": [200, ROLES],
      "GET /v1/site/users": [200, USERS],
      "PUT /v1/site/roles/u-admin": [200, { userId: "u-admin", role: "user" }],
      "PUT /v1/site/roles/u-bob": [200, { userId: "u-bob", role: "admin" }],
    });
    renderSite(<RolesPage />, "owner");
    await userEvent.click(await screen.findByRole("button", { name: "Revoke Admin from Abe" }));
    await answerConfirm("Revoke Admin from Abe?", "Cancel");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Revoke Admin from Abe" }));
    expect(await answerConfirm("Revoke Admin from Abe?", "Revoke Admin")).toMatch(/become a User/);
    await screen.findByText("Abe is now a User.");
    const grant = await openForm("Grant Admin");
    // Only active plain users are offered.
    const options = within(grant)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual(["Choose a user…", "Bob (u-bob@x.io)"]);
    await userEvent.selectOptions(within(grant).getByLabelText("User"), "u-bob");
    await userEvent.click(within(grant).getByRole("button", { name: "Make Admin" }));
    await screen.findByText("Bob is now an Admin.");
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => [c.url, JSON.parse(String(c.body))])).toEqual([
      ["/v1/site/roles/u-admin", { role: "user" }],
      ["/v1/site/roles/u-bob", { role: "admin" }],
    ]);
  });
  it("asks before transferring ownership and sends nothing when cancelled", async () => {
    const calls = stubApi({
      "GET /v1/site/roles": [200, ROLES],
      "GET /v1/site/users": [200, USERS],
    });
    renderSite(<RolesPage />, "owner");
    const form = await screen.findByRole("form", { name: "Transfer ownership" });
    await userEvent.selectOptions(within(form).getByLabelText("New Owner"), "u-bob");
    await userEvent.click(within(form).getByRole("button", { name: "Transfer ownership" }));
    expect(await answerConfirm("Make Bob the Owner?", "Cancel")).toMatch(/Only they can undo/);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });
});

describe("Teams", () => {
  const TEAMS = {
    teams: [{ id: "t-1", slug: "fin", name: "Finance", createdAt: "2026-10-01T10:00:00Z" }],
  };

  it("creates a team with a suggested slug and its first team admin", async () => {
    const calls = stubApi({
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/users": [200, USERS],
      "POST /v1/site/teams": [
        201,
        { team: { id: "t-2", slug: "marketing-sales", name: "Marketing & Sales" } },
      ],
    });
    renderSite(<TeamsPage />);
    await screen.findByRole("heading", { name: "Teams (1)" });
    await userEvent.click(screen.getByRole("button", { name: "Create a team" }));
    const form = await screen.findByRole("form", { name: "Create a team" });
    await userEvent.type(within(form).getByLabelText("Name"), "Marketing & Sales");
    expect((within(form).getByLabelText("Slug") as HTMLInputElement).value).toBe("marketing-sales");
    // Deactivated users can't be named first team admin.
    expect(within(form).queryByRole("option", { name: /Gus/ })).toBeNull();
    await userEvent.selectOptions(within(form).getByLabelText("First team admin"), "u-bob");
    await userEvent.click(within(form).getByRole("button", { name: "Create team" }));
    await screen.findByText("Created Marketing & Sales.");
    const post = must(calls.find((c) => c.method === "POST"));
    expect(JSON.parse(String(post.body))).toEqual({
      slug: "marketing-sales",
      name: "Marketing & Sales",
      adminUserId: "u-bob",
    });
  });

  it("shows slug_taken and reads a roster", async () => {
    const calls = stubApi({
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/users": [200, USERS],
      "POST /v1/site/teams": [
        409,
        { code: "slug_taken", message: "Another team already uses that slug." },
      ],
      "GET /v1/site/teams/t-1/members": [
        200,
        {
          members: [
            { userId: "u-bob", name: "Bob", email: "b@x.io", role: "team_admin", joinedAt: "" },
          ],
        },
      ],
    });
    renderSite(<TeamsPage />);
    await screen.findByRole("heading", { name: "Teams (1)" });
    await userEvent.click(screen.getByRole("button", { name: "Create a team" }));
    const form = await screen.findByRole("form", { name: "Create a team" });
    await userEvent.type(within(form).getByLabelText("Name"), "Finance");
    await userEvent.selectOptions(within(form).getByLabelText("First team admin"), "u-bob");
    await userEvent.click(within(form).getByRole("button", { name: "Create team" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/already uses that slug/);
    // The error shows in the panel; closing still asks, since the draft was not saved.
    await userEvent.keyboard("{Escape}");
    await answerConfirm("Discard your changes?", "Discard and close");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Opening another panel starts without the old error.
    await userEvent.click(screen.getByRole("button", { name: "Rename Finance" }));
    const rename = await screen.findByRole("dialog", { name: "Rename Finance" });
    expect(within(rename).queryByRole("alert")).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "Manage members of Finance" }));
    expect(await screen.findByRole("dialog", { name: "Finance" })).toBeTruthy();
    const roster = await screen.findByRole("table", { name: "Members of Finance" });
    expect(within(roster).getByRole("rowheader", { name: "Bob" })).toBeTruthy();
    expect(roster.textContent).toMatch(/b@x\.io/);
    expect(summary(calls)).toContain("GET /v1/site/teams/t-1/members");
  });

  it("renames a team", async () => {
    const calls = stubApi({
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/users": [200, USERS],
      "PATCH /v1/site/teams/t-1": [
        200,
        { team: { id: "t-1", slug: "fin", name: "Finance & Ops" } },
      ],
    });
    renderSite(<TeamsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Rename Finance" }));
    const panel = await screen.findByRole("dialog", { name: "Rename Finance" });
    const input = within(panel).getByLabelText("Name");
    await userEvent.clear(input);
    await userEvent.type(input, "Finance & Ops");
    await userEvent.click(within(panel).getByRole("button", { name: "Save" }));
    await screen.findByText("Renamed to Finance & Ops.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const patch = must(calls.find((c) => c.method === "PATCH"));
    expect(JSON.parse(String(patch.body))).toEqual({ name: "Finance & Ops" });
  });
});

describe("Teams: keyboard flow of rename", () => {
  it("opens details from the name, Rename switches to the form, Escape asks and focus returns", async () => {
    stubApi({
      "GET /v1/site/teams": [200, { teams: [{ id: "t-1", slug: "fin", name: "Finance" }] }],
      "GET /v1/site/users": [200, USERS],
      "GET /v1/site/teams/t-1/members": [200, { members: [] }],
    });
    renderSite(<TeamsPage />);
    const name = await screen.findByRole("button", { name: "Finance" });
    await userEvent.click(name);
    const details = await screen.findByRole("dialog", { name: "Finance" });
    expect(details.textContent).toMatch(/fin/);
    await userEvent.click(within(details).getByRole("button", { name: "Rename" }));
    const panel = await screen.findByRole("dialog", { name: "Rename Finance" });
    const input = within(panel).getByLabelText("Name");
    expect(document.activeElement).toBe(input);
    await userEvent.type(input, " (old)");
    await userEvent.keyboard("{Escape}");
    await answerConfirm("Discard your changes?", "Discard and close");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(name));
    await userEvent.click(screen.getByRole("button", { name: "Rename Finance" }));
    expect(
      (within(await screen.findByRole("dialog")).getByLabelText("Name") as HTMLInputElement).value,
    ).toBe("Finance");
  });
});

describe("Settings: Workspace deletion approval (KOBE-791)", () => {
  it("lets the Site owner change the rule", async () => {
    const calls = stubApi({
      "GET /v1/site/settings": [
        200,
        { requireTwoFactor: false, workspaceDeletionRule: "two_admins" },
      ],
      "PUT /v1/site/settings": [
        200,
        { requireTwoFactor: false, workspaceDeletionRule: "owner_only" },
      ],
    });
    renderSite(<SettingsPage />, "owner");
    const form = await screen.findByRole("form", { name: "Workspace deletion approval" });
    await userEvent.click(within(form).getByLabelText("Site owner only"));
    await userEvent.click(within(form).getByRole("button", { name: "Save approval rule" }));
    await screen.findByText("Workspace deletion approval: Site owner only.");
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body))).toEqual({ workspaceDeletionRule: "owner_only" });
  });

  it("shows it read-only to a Site admin", async () => {
    stubApi({
      "GET /v1/site/settings": [
        200,
        { requireTwoFactor: false, workspaceDeletionRule: "two_admins" },
      ],
    });
    renderSite(<SettingsPage />, "admin");
    const form = await screen.findByRole("form", { name: "Workspace deletion approval" });
    expect((within(form).getByLabelText("Two site admins") as HTMLInputElement).checked).toBe(true);
    expect((within(form).getByLabelText("Site owner only") as HTMLInputElement).disabled).toBe(
      true,
    );
    expect(within(form).queryByRole("button", { name: "Save approval rule" })).toBeNull();
    expect(form.textContent).toMatch(/Only the Site owner can change this/);
  });
});

describe("Settings: Smart Starters (KOBE-896)", () => {
  it("is allowed by default and a Site admin stops allowing it", async () => {
    const calls = stubApi({
      "GET /v1/site/settings": [
        [200, { requireTwoFactor: false, smartStartersAllowed: true }],
        [200, { requireTwoFactor: false, smartStartersAllowed: false }],
      ],
      "PUT /v1/site/settings": [200, { requireTwoFactor: false, smartStartersAllowed: false }],
    });
    renderSite(<SettingsPage />, "admin");
    const form = within(await screen.findByRole("form", { name: "Smart Starters" }));
    const box = form.getByRole("checkbox", { name: /Allow Smart Starters/ }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(form.getByRole("link", { name: "How Smart Starters work" }).getAttribute("href")).toBe(
      "/docs/chat/smart-starters",
    );
    await userEvent.click(box);
    await userEvent.click(form.getByRole("button", { name: "Save Smart Starters" }));
    await screen.findByText(/Smart Starters are not allowed on this site/);
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body))).toEqual({ smartStartersAllowed: false });
  });
});

describe("Settings: suggestions for attachments (KOBE-1002)", () => {
  it("is allowed by default and a Site admin stops allowing it", async () => {
    const calls = stubApi({
      "GET /v1/site/settings": [
        [200, { requireTwoFactor: false, contextStartersAllowed: true }],
        [200, { requireTwoFactor: false, contextStartersAllowed: false }],
      ],
      "PUT /v1/site/settings": [200, { requireTwoFactor: false, contextStartersAllowed: false }],
    });
    renderSite(<SettingsPage />, "admin");
    const form = within(await screen.findByRole("form", { name: "Suggestions for attachments" }));
    const box = form.getByRole("checkbox", {
      name: /Allow suggestions for attachments/,
    }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(
      form.getByRole("link", { name: "How suggestions for attachments work" }).getAttribute("href"),
    ).toBe("/docs/chat/smart-starters#suggestions-for-your-attachments");
    await userEvent.click(box);
    await userEvent.click(form.getByRole("button", { name: "Save suggestions for attachments" }));
    await screen.findByText(/Suggestions for attachments are not allowed on this site/);
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body))).toEqual({ contextStartersAllowed: false });
  });

  it("is not shown by a server that does not have it", async () => {
    stubApi({ "GET /v1/site/settings": [200, { requireTwoFactor: false }] });
    renderSite(<SettingsPage />, "admin");
    await screen.findByRole("heading", { name: "Settings" });
    expect(screen.queryByRole("form", { name: "Suggestions for attachments" })).toBeNull();
  });
});

describe("Settings: file version history (KOBE-877)", () => {
  it("shows the defaults, refuses values out of range and saves a change", async () => {
    const calls = stubApi({
      "GET /v1/site/settings": [
        [200, { requireTwoFactor: false, fileVersionKeepVersions: 50, fileVersionKeepDays: 30 }],
        [200, { requireTwoFactor: false, fileVersionKeepVersions: 20, fileVersionKeepDays: 90 }],
      ],
      "PUT /v1/site/settings": [
        200,
        { requireTwoFactor: false, fileVersionKeepVersions: 20, fileVersionKeepDays: 90 },
      ],
    });
    renderSite(<SettingsPage />, "admin");
    const form = within(await screen.findByRole("form", { name: "File version history" }));
    const versions = form.getByLabelText("Versions kept per file") as HTMLInputElement;
    const days = form.getByLabelText("Days every version is kept") as HTMLInputElement;
    expect([versions.value, days.value]).toEqual(["50", "30"]);
    const save = form.getByRole("button", { name: "Save version history" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await userEvent.clear(versions);
    await userEvent.type(versions, "1001");
    expect(save.disabled).toBe(true);
    expect(form.getByText("A whole number from 1 to 1000.")).toBeTruthy();
    await userEvent.clear(versions);
    await userEvent.type(versions, "20");
    await userEvent.clear(days);
    await userEvent.type(days, "90");
    await userEvent.click(save);
    await screen.findByText(
      "File versions are now kept for the newest 20 per file or 90 days, whichever keeps more.",
    );
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body))).toEqual({
      fileVersionKeepVersions: 20,
      fileVersionKeepDays: 90,
    });
  });
});

describe("Settings: connector input requests (KOBE-986)", () => {
  it("shows the waiting time, refuses values out of range and saves a change", async () => {
    const calls = stubApi({
      "GET /v1/site/settings": [
        [200, { requireTwoFactor: false, mcpElicitationTimeoutMinutes: 10 }],
        [200, { requireTwoFactor: false, mcpElicitationTimeoutMinutes: 15 }],
      ],
      "PUT /v1/site/settings": [200, { requireTwoFactor: false, mcpElicitationTimeoutMinutes: 15 }],
    });
    renderSite(<SettingsPage />, "admin");
    const form = within(await screen.findByRole("form", { name: "Connector input requests" }));
    const field = form.getByLabelText(
      "Connector input requests: wait for an answer (minutes)",
    ) as HTMLInputElement;
    expect(field.value).toBe("10");
    expect(form.getByText(/A tool call's own shorter time limit wins/)).toBeTruthy();
    const save = form.getByRole("button", { name: "Save waiting time" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await userEvent.clear(field);
    await userEvent.type(field, "31");
    expect(save.disabled).toBe(true);
    expect(form.getByText("A whole number from 1 to 30.")).toBeTruthy();
    await userEvent.clear(field);
    await userEvent.type(field, "15");
    await userEvent.click(save);
    await screen.findByText("Connector input requests now wait 15 minutes for an answer.");
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body))).toEqual({ mcpElicitationTimeoutMinutes: 15 });
  });
});

describe("Settings: agent safety check (KOBE-1033)", () => {
  it("shows the minimum Orbit score, refuses values out of range and saves a change", async () => {
    const calls = stubApi({
      "GET /v1/site/settings": [
        [200, { requireTwoFactor: false, agentsPublishMinOrbitScore: 80 }],
        [200, { requireTwoFactor: false, agentsPublishMinOrbitScore: 70 }],
      ],
      "PUT /v1/site/settings": [200, { requireTwoFactor: false, agentsPublishMinOrbitScore: 70 }],
    });
    const { container } = renderSite(<SettingsPage />, "admin");
    const form = within(await screen.findByRole("form", { name: "Agent safety check" }));
    const field = form.getByLabelText(
      "Minimum Orbit score to publish a widened agent",
    ) as HTMLInputElement;
    expect(field.value).toBe("80");
    const save = form.getByRole("button", { name: "Save minimum score" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await userEvent.clear(field);
    await userEvent.type(field, "101");
    expect(save.disabled).toBe(true);
    expect(form.getByText("A whole number from 0 to 100.")).toBeTruthy();
    await userEvent.clear(field);
    await userEvent.type(field, "70");
    await expectNoAxeViolations(container);
    await userEvent.click(save);
    await screen.findByText(
      "Agents that widen what they can do now need an Orbit score of at least 70.",
    );
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body))).toEqual({ agentsPublishMinOrbitScore: 70 });
  });
});

describe("Settings", () => {
  it("doesn't let an Admin turn required 2FA off", async () => {
    stubApi({
      "GET /v1/site/settings": [200, { requireTwoFactor: true }],
    });
    renderSite(<SettingsPage />, "admin");
    const box = (await screen.findAllByRole("checkbox"))[0] as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(true);
    expect(screen.getByText("Only the Owner can turn this off.")).toBeTruthy();
  });

  it("saves the setting", async () => {
    const calls = stubApi({
      "GET /v1/site/settings": [200, { requireTwoFactor: false }],
      "PUT /v1/site/settings": [200, { requireTwoFactor: true }],
    });
    renderSite(<SettingsPage />, "admin");
    await userEvent.click((await screen.findAllByRole("checkbox"))[0] as HTMLElement);
    await userEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    await screen.findByText(/now required/);
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body))).toEqual({ requireTwoFactor: true });
  });
});

describe("Settings: the Kaiju connector switch (KOBE-623)", () => {
  it("shows off / docs / admin with docs chosen, and round-trips a change", async () => {
    const calls = stubApi({
      "GET /v1/site/settings": [
        [200, { requireTwoFactor: false, kaijuMcpMode: "docs" }],
        [200, { requireTwoFactor: false, kaijuMcpMode: "admin" }],
      ],
      "PUT /v1/site/settings": [200, { requireTwoFactor: false, kaijuMcpMode: "admin" }],
    });
    renderSite(<SettingsPage />, "admin");
    const form = within(await screen.findByRole("form", { name: "Kaiju connector" }));
    expect((form.getByRole("radio", { name: "Docs only" }) as HTMLInputElement).checked).toBe(true);
    expect(form.getByRole("radio", { name: "Off" })).toBeTruthy();
    await userEvent.click(form.getByRole("radio", { name: "Docs and admin tools" }));
    await userEvent.click(form.getByRole("button", { name: "Save Kaiju connector" }));
    await screen.findByText("Kaiju connector: Docs and admin tools.");
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body))).toEqual({ kaijuMcpMode: "admin" });
    expect(
      (
        within(screen.getByRole("form", { name: "Kaiju connector" })).getByRole("radio", {
          name: "Docs and admin tools",
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
  });

  it("shows the Kaiju admin limits with their defaults and saves a change (KOBE-814)", async () => {
    const calls = stubApi({
      "GET /v1/site/settings": [
        [
          200,
          {
            requireTwoFactor: false,
            kaijuMcpMode: "admin",
            kaijuReadsPerMinute: 60,
            kaijuWritesPerHour: 30,
          },
        ],
        [
          200,
          {
            requireTwoFactor: false,
            kaijuMcpMode: "admin",
            kaijuReadsPerMinute: 90,
            kaijuWritesPerHour: 30,
          },
        ],
      ],
      "PUT /v1/site/settings": [
        200,
        {
          requireTwoFactor: false,
          kaijuMcpMode: "admin",
          kaijuReadsPerMinute: 90,
          kaijuWritesPerHour: 30,
        },
      ],
    });
    renderSite(<SettingsPage />, "admin");
    const form = within(await screen.findByRole("form", { name: "Kaiju admin limits" }));
    const reads = form.getByLabelText(/admin reads per person per minute/i) as HTMLInputElement;
    expect(reads.value).toBe("60");
    expect(form.getByText(/default is 60/)).toBeTruthy();
    expect(form.getByText(/default is 30/)).toBeTruthy();
    await userEvent.clear(reads);
    await userEvent.type(reads, "90");
    await userEvent.click(form.getByRole("button", { name: "Save Kaiju limits" }));
    await screen.findByText(/Kaiju admin limits now 90 reads per minute and 30 writes per hour/);
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body))).toEqual({
      kaijuReadsPerMinute: 90,
      kaijuWritesPerHour: 30,
    });
  });

  it("is absent on a server that predates the switch", async () => {
    stubApi({ "GET /v1/site/settings": [200, { requireTwoFactor: false }] });
    renderSite(<SettingsPage />, "admin");
    await screen.findAllByRole("checkbox");
    expect(screen.queryByRole("form", { name: "Kaiju connector" })).toBeNull();
  });
});

describe("Isolation", () => {
  const MISSING = {
    state: "missing",
    agents_enabled: false,
    runtime_class_name: "gvisor",
    message: 'RuntimeClass "gvisor" has handler "runc", which is not gVisor or Kata.',
    checked_at: "2026-10-01T10:00:00Z",
    docs: "docs/install.md#isolation",
  };

  it("shows the fix when the runtime is missing, and re-checks", async () => {
    const calls = stubApi({
      "GET /v1/site/isolation": [200, MISSING],
      "POST /v1/site/isolation/check": [
        200,
        {
          state: "verified",
          agentsEnabled: true,
          runtimeClassName: "gvisor",
          handler: "runsc",
          checkedAt: "2026-10-01T10:01:00Z",
        },
      ],
    });
    renderSite(<IsolationPage />);
    const fix = await screen.findByRole("region", { name: /isolation runtime missing/ });
    expect(fix.textContent).toMatch(/handler "runc"/);
    expect(fix.textContent).toMatch(/install-gvisor-k3s\.sh/);
    expect(fix.textContent).toMatch(/docs\/install\.md#isolation/);
    const details = screen.getByLabelText("Isolation status");
    expect(details.textContent).toMatch(/Runtime checkMissing.*AgentsDisabled.*RuntimeClassgvisor/);
    await userEvent.click(screen.getByRole("button", { name: "Re-check now" }));
    await screen.findByText("Isolation verified: agents are enabled.");
    expect(screen.queryByRole("region", { name: /isolation runtime missing/ })).toBeNull();
    expect(screen.getByText("runsc")).toBeTruthy();
    expect(summary(calls)).toEqual(["GET /v1/site/isolation", "POST /v1/site/isolation/check"]);
  });

  it("reports a server without the isolation route", async () => {
    stubApi({});
    renderSite(<IsolationPage />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/unrouted|not found/i);
  });
});

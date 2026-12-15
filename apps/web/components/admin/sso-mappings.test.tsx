// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../lib/testing/must";
import { SsoMappingsPage } from "./site/sso-mappings-page";
import { MembersPage, managedByLabel } from "./team/members-page";
import {
  forbidNativeConfirm,
  ME,
  answerConfirm,
  renderSite,
  renderTeam,
  stubApi,
  summary,
} from "./testing";

/** KOBE-627 (spec sso-oidc-scim §7, SSO6, SSO10): access mappings and managed memberships. */
const P = "p-entra";
const MEMBERS = {
  members: [
    {
      userId: ME.id,
      name: ME.name,
      email: ME.email,
      role: "team_admin",
      joinedAt: "2026-10-01T10:00:00Z",
      addedVia: null,
      managedBy: null,
    },
    {
      userId: "u-bob",
      name: "Bob",
      email: "b@x.io",
      role: "contributor",
      joinedAt: "2026-10-01T10:00:00Z",
      addedVia: "idp",
      managedBy: { providerId: P, providerName: "Contoso Entra" },
    },
  ],
};

beforeEach(() => {
  forbidNativeConfirm();
  vi.stubGlobal("location", { ...window.location, assign: vi.fn(), reload: vi.fn() });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Team console: managed memberships", () => {
  it("shows Managed by <provider> and offers no role change or removal for that row", async () => {
    stubApi({ "GET /v1/team/members": [200, MEMBERS] });
    renderTeam(<MembersPage />);
    const row = must((await screen.findByText(managedByLabel("Contoso Entra"))).closest("tr"));
    expect(row.textContent).toContain("Contributor");
    expect(within(row).queryByLabelText("Role of Bob")).toBeNull();
    expect(within(row).queryByRole("button", { name: /Remove/ })).toBeNull();
    expect(
      within(row).getByRole("button", { name: "Take over the membership of Bob" }),
    ).toBeTruthy();
    // The team's own rows keep their controls.
    expect(screen.getByLabelText(`Role of ${ME.name}`)).toBeTruthy();
  });

  it("offers no Take over of the admin's own managed row (review finding 4)", async () => {
    const mine = {
      ...MEMBERS.members[0],
      addedVia: "idp",
      managedBy: { providerId: P, providerName: "Contoso Entra" },
    };
    stubApi({ "GET /v1/team/members": [200, { members: [mine, MEMBERS.members[1]] }] });
    renderTeam(<MembersPage />);
    await screen.findByText("Bob");
    expect(
      screen.queryByRole("button", { name: `Take over the membership of ${ME.name}` }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Take over the membership of Bob" })).toBeTruthy();
  });

  it("takes a membership over after confirmation", async () => {
    const calls = stubApi({
      "GET /v1/team/members": [
        [200, MEMBERS],
        [
          200,
          {
            members: [
              MEMBERS.members[0],
              { ...MEMBERS.members[1], addedVia: null, managedBy: null },
            ],
          },
        ],
      ],
      "POST /v1/team/members/u-bob/take-over": [200, { userId: "u-bob", managedBy: null }],
    });
    renderTeam(<MembersPage />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Take over the membership of Bob" }),
    );
    expect(summary(calls)).not.toContain("POST /v1/team/members/u-bob/take-over");
    await answerConfirm("Take over Bob's membership?", "Take over");
    await screen.findByText("Bob's membership is now managed by the team.");
    expect(summary(calls)).toContain("POST /v1/team/members/u-bob/take-over");
    expect(await screen.findByLabelText("Role of Bob")).toBeTruthy();
  });

  it("lists the team's access mappings read-only, on request", async () => {
    const calls = stubApi({
      "GET /v1/team/members": [200, MEMBERS],
      "GET /v1/team/sso-mappings": [
        200,
        {
          mappings: [
            {
              id: "m1",
              providerId: P,
              providerName: "Contoso Entra",
              claimValue: "kaiju.fin.builder",
              role: "contributor",
            },
          ],
        },
      ],
    });
    renderTeam(<MembersPage />);
    await screen.findByText("Bob");
    expect(summary(calls)).not.toContain("GET /v1/team/sso-mappings");
    await userEvent.click(screen.getByRole("button", { name: "Show access mappings" }));
    const table = await screen.findByRole("table", { name: /Access mappings for this team/ });
    expect(table.textContent).toContain("kaiju.fin.builder");
    expect(within(table).queryByRole("button")).toBeNull();
  });
});

const SSO = {
  providers: [
    {
      id: P,
      slug: "entra",
      displayName: "Contoso Entra",
      accessClaim: "roles",
      enabled: true,
      managedBy: "helm",
    },
  ],
  mappings: [
    {
      id: "m1",
      providerId: P,
      claimValue: "kaiju.fin.member",
      teamId: "t-fin",
      teamSlug: "finance",
      teamName: "Finance",
      role: "member",
      createdAt: "2026-11-01T10:00:00Z",
    },
  ],
  appliesAt: "next_sign_in",
};
const TEAMS = { teams: [{ id: "t-fin", slug: "finance", name: "Finance" }] };

describe("Site console: SSO access mappings", () => {
  it("KOBE-775: tells the admin how to avoid the groups overage on a groups provider only", async () => {
    const groups = {
      ...SSO.providers[0],
      id: "p-kc",
      displayName: "Keycloak",
      accessClaim: "groups",
    };
    stubApi({
      "GET /v1/site/sso/mappings": [200, { ...SSO, providers: [SSO.providers[0], groups] }],
      "GET /v1/site/teams": [200, TEAMS],
    });
    renderSite(<SsoMappingsPage />);
    const hints = await screen.findAllByText(/more than 200 groups/);
    expect(hints).toHaveLength(1);
    expect(hints[0]?.textContent).toMatch(/team access stays as it is/);
    expect(hints[0]?.textContent).toMatch(/groups assigned to the application/);
  });

  it("lists a provider's mappings and offers team roles only (SSO6)", async () => {
    stubApi({ "GET /v1/site/sso/mappings": [200, SSO], "GET /v1/site/teams": [200, TEAMS] });
    renderSite(<SsoMappingsPage />);
    const table = await screen.findByRole("table", { name: "Access mappings of Contoso Entra" });
    expect(table.textContent).toContain("kaiju.fin.member");
    expect(table.textContent).toContain("Finance");
    expect(screen.getByRole("heading", { name: "Contoso Entra (1)" })).toBeTruthy();
    // The form is in the side panel, opened by the heading's +.
    expect(screen.queryByRole("form")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Add a mapping to Contoso Entra" }));
    const panel = await screen.findByRole("dialog", { name: "Add a mapping to Contoso Entra" });
    const roles = within(
      within(panel).getByRole("form", { name: "Add a mapping to Contoso Entra" }),
    )
      .getByLabelText("Team role")
      .querySelectorAll("option");
    expect([...roles].map((o) => o.value)).toEqual(["team_admin", "contributor", "member"]);
  });

  it("adds and deletes a mapping", async () => {
    const calls = stubApi({
      "GET /v1/site/sso/mappings": [
        [200, SSO],
        [200, SSO],
        [200, { ...SSO, mappings: [] }],
      ],
      "GET /v1/site/teams": [200, TEAMS],
      [`POST /v1/site/sso/providers/${P}/mappings`]: [201, { mapping: SSO.mappings[0] }],
      [`DELETE /v1/site/sso/providers/${P}/mappings/m1`]: [204],
    });
    renderSite(<SsoMappingsPage />);
    const add = await screen.findByRole("button", { name: "Add a mapping to Contoso Entra" });
    await userEvent.click(add);
    const panel = await screen.findByRole("dialog", { name: "Add a mapping to Contoso Entra" });
    const form = within(panel).getByRole("form", { name: "Add a mapping to Contoso Entra" });
    await userEvent.type(within(form).getByLabelText("App role or group"), "kaiju.fin.admin");
    await userEvent.selectOptions(within(form).getByLabelText("Team"), "t-fin");
    await userEvent.selectOptions(within(form).getByLabelText("Team role"), "team_admin");
    await userEvent.click(within(form).getByRole("button", { name: "Add mapping" }));
    await screen.findByText("kaiju.fin.admin now gives Team admin.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(add);
    const post = must(calls.find((c) => c.method === "POST"));
    expect(JSON.parse(String(post.body))).toEqual({
      claimValue: "kaiju.fin.admin",
      teamId: "t-fin",
      role: "team_admin",
    });

    const del = screen.getByRole("button", { name: "Delete mapping kaiju.fin.member to Finance" });
    expect(del.getAttribute("data-variant")).toBe("danger");
    await userEvent.click(del);
    await answerConfirm("Delete the mapping kaiju.fin.member → Finance?", "Delete mapping");
    await waitFor(() =>
      expect(summary(calls)).toContain(`DELETE /v1/site/sso/providers/${P}/mappings/m1`),
    );
    // The list emptied: focus moves to the provider's heading, not the page's start.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Contoso Entra (0)" }),
      ),
    );
  });

  it("says when no provider is configured", async () => {
    stubApi({
      "GET /v1/site/sso/mappings": [200, { providers: [], mappings: [] }],
      "GET /v1/site/teams": [200, TEAMS],
    });
    renderSite(<SsoMappingsPage />);
    await screen.findByText("No single sign-on provider is configured yet.");
  });

  it("offers a labelled Add a mapping button on a provider without mappings (LP-3)", async () => {
    stubApi({
      "GET /v1/site/sso/mappings": [200, { ...SSO, mappings: [] }],
      "GET /v1/site/teams": [200, TEAMS],
    });
    renderSite(<SsoMappingsPage />);
    await screen.findByText("No mappings: nobody gets access through it.");
    expect(screen.getByRole("heading", { name: "Contoso Entra (0)" })).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Add a mapping to Contoso Entra" });
    expect(buttons).toHaveLength(2);
    await userEvent.click(must(buttons[1]));
    expect(
      await screen.findByRole("dialog", { name: "Add a mapping to Contoso Entra" }),
    ).toBeTruthy();
  });

  it("has no axe violations", async () => {
    stubApi({ "GET /v1/site/sso/mappings": [200, SSO], "GET /v1/site/teams": [200, TEAMS] });
    const { container } = renderSite(<SsoMappingsPage />);
    await screen.findByRole("table", { name: "Access mappings of Contoso Entra" });
    const result = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

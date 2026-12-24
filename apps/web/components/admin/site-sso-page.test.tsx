// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../lib/testing/must";
import { SiteSsoPage } from "./site/sso-page";
import { answerConfirm, forbidNativeConfirm, renderSite, stubApi } from "./testing";

const TENANT = "11111111-2222-4333-8444-555555555555";
const BASE = "/v1/site/sso/providers";
const SECRET = "typed-secret-value-123";

const provider = (over: Record<string, unknown> = {}) => ({
  id: "p-1",
  slug: "contoso",
  display_name: "Contoso",
  kind: "entra",
  issuer: `https://login.microsoftonline.com/${TENANT}/v2.0`,
  tenant_id: TENANT,
  client_id: "app-id",
  subject_claim: "oid",
  access_claim: "roles",
  mfa_rule: { amr_any: ["mfa"], acr_any: [], acrs_any: ["c1"] },
  allowed_email_domains: [],
  jit_provisioning: true,
  max_session_hours: null,
  enabled: false,
  managed_by: "console",
  client_secret: "set",
  redirect_uri: "https://kaiju.example.com/api/auth/sso/callback/contoso",
  linked_identities: 0,
  created_at: "2026-11-11T10:00:00Z",
  updated_at: "2026-11-11T10:00:00Z",
  ...over,
});
const HELM = provider({
  id: "p-2",
  slug: "corp",
  display_name: "Corp",
  managed_by: "helm",
  enabled: true,
  client_secret: "missing",
});
const PASSED = {
  ok: true,
  issuer: `https://login.microsoftonline.com/${TENANT}/v2.0`,
  checks: [
    { id: "tenant_pinned", ok: true, message: "The issuer is tenant-specific." },
    { id: "pkce_s256", ok: true, message: "PKCE with S256 is supported." },
  ],
};

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const body = (calls: ReturnType<typeof stubApi>, method: string) =>
  JSON.parse(String(must(calls.find((c) => c.method === method)).body)) as Record<string, unknown>;

async function noAxeViolations(container: HTMLElement) {
  const result = await axe.run(container, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    // No layout in the test DOM: contrast is checked by the theme tests and the browser spec.
    rules: { "color-contrast": { enabled: false } },
  });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

describe("site single sign-on page (KOBE-626, list-first KOBE-997)", () => {
  it("lists providers with a count; a Helm provider is read-only (ac-4)", async () => {
    stubApi({ [`GET ${BASE}`]: [200, { providers: [provider(), HELM] }] });
    renderSite(<SiteSsoPage />);
    const helmRow = must((await screen.findByRole("rowheader", { name: /^Corp/ })).closest("tr"));
    expect(screen.getByRole("heading", { name: "Providers (2)" })).toBeTruthy();
    expect(within(helmRow).getByText("Set in Helm values")).toBeTruthy();
    expect(within(helmRow).getByText("Missing")).toBeTruthy();
    expect(within(helmRow).getByRole("button", { name: "Test discovery for Corp" })).toBeTruthy();
    expect(
      within(helmRow).getByRole("button", { name: "SCIM provisioning for Corp" }),
    ).toBeTruthy();
    for (const name of [/Edit/, /Turn (on|off)/, /Delete/]) {
      expect(within(helmRow).queryByRole("button", { name })).toBeNull();
    }
    const consoleRow = must(screen.getByRole("rowheader", { name: /^Contoso/ }).closest("tr"));
    for (const name of ["Edit Contoso", "Turn on Contoso", "Delete Contoso"]) {
      expect(within(consoleRow).getByRole("button", { name })).toBeTruthy();
    }
    const del = within(consoleRow).getByRole("button", { name: "Delete Contoso" });
    expect(del.getAttribute("data-variant")).toBe("danger");
    expect(consoleRow.textContent).toContain("/api/auth/sso/callback/contoso");
  });

  it("adds an Entra provider in the panel and clears the secret field after saving", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [
        [200, { providers: [] }],
        [200, { providers: [provider()] }],
      ],
      [`POST ${BASE}`]: [201, { provider: provider(), discovery: PASSED }],
    });
    renderSite(<SiteSsoPage />);
    await screen.findByText("No identity provider yet.");
    // LP-3: the + and the empty state's own button.
    const adds = screen.getAllByRole("button", { name: "Add a provider" });
    expect(adds).toHaveLength(2);
    await userEvent.click(must(adds[0]));
    const panel = await screen.findByRole("dialog", { name: "Add a provider" });
    const form = within(panel).getByRole("form", { name: "Add a provider" });
    await userEvent.type(within(form).getByLabelText(/Display name/), "Contoso");
    await userEvent.type(within(form).getByLabelText(/Slug/), "contoso");
    await userEvent.type(within(form).getByLabelText(/Directory \(tenant\) ID/), TENANT);
    await userEvent.type(within(form).getByLabelText(/Client ID/), "app-id");
    const secret = within(form).getByLabelText(/Client secret/) as HTMLInputElement;
    expect(secret.type).toBe("password");
    await userEvent.type(secret, SECRET);
    await userEvent.click(within(form).getByRole("button", { name: "Add provider" }));
    expect(await screen.findByText(/Added Contoso/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByRole("heading", { name: "Providers (1)" })).toBeTruthy();
    expect(body(calls, "POST")).toEqual({
      kind: "entra",
      tenantId: TENANT,
      slug: "contoso",
      displayName: "Contoso",
      clientId: "app-id",
      clientSecret: SECRET,
      accessClaim: "roles",
    });
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  it("shows a save error inside the panel and keeps it open", async () => {
    stubApi({
      [`GET ${BASE}`]: [200, { providers: [] }],
      [`POST ${BASE}`]: [409, { error: "slug_taken", message: "That slug is in use." }],
    });
    renderSite(<SiteSsoPage />);
    await userEvent.click(
      must((await screen.findAllByRole("button", { name: "Add a provider" }))[0]),
    );
    const panel = await screen.findByRole("dialog", { name: "Add a provider" });
    await userEvent.type(within(panel).getByLabelText(/Display name/), "Contoso");
    await userEvent.type(within(panel).getByLabelText(/Slug/), "contoso");
    await userEvent.type(within(panel).getByLabelText(/Directory \(tenant\) ID/), TENANT);
    await userEvent.type(within(panel).getByLabelText(/Client ID/), "app-id");
    await userEvent.type(within(panel).getByLabelText(/Client secret/), SECRET);
    await userEvent.click(within(panel).getByRole("button", { name: "Add provider" }));
    expect(await within(panel).findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Add a provider" })).toBeTruthy();
  });

  it("tests discovery on the form and shows each check", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [200, { providers: [] }],
      [`POST ${BASE}/test`]: [
        200,
        {
          discovery: {
            ok: false,
            issuer: null,
            failure: "multi_tenant_issuer",
            message: "Kaiju accepts only a tenant-specific issuer.",
            checks: [
              {
                id: "tenant_pinned",
                ok: false,
                message: "Kaiju accepts only a tenant-specific issuer.",
              },
            ],
          },
        },
      ],
    });
    renderSite(<SiteSsoPage />);
    await userEvent.click(
      must((await screen.findAllByRole("button", { name: "Add a provider" }))[0]),
    );
    const panel = await screen.findByRole("dialog", { name: "Add a provider" });
    await userEvent.type(within(panel).getByLabelText(/Directory \(tenant\) ID/), "common");
    await userEvent.click(within(panel).getByRole("button", { name: "Test discovery" }));
    expect(await within(panel).findByText("Discovery failed")).toBeTruthy();
    const checks = within(panel).getByRole("list", { name: "Discovery checks" });
    expect(checks.textContent).toContain("Failed: Kaiju accepts only a tenant-specific issuer.");
    expect(body(calls, "POST")).toEqual({ kind: "entra", tenantId: "common" });
  });

  it("edits from the row's icon without sending a secret unless one is typed", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [200, { providers: [provider()] }],
      [`PATCH ${BASE}/p-1`]: [200, { provider: provider({ display_name: "Contoso Ltd" }) }],
    });
    renderSite(<SiteSsoPage />);
    const edit = await screen.findByRole("button", { name: "Edit Contoso" });
    await userEvent.click(edit);
    const panel = await screen.findByRole("dialog", { name: "Edit Contoso" });
    const form = within(panel).getByRole("form", { name: "Edit provider" });
    expect((within(form).getByLabelText(/Client secret/) as HTMLInputElement).value).toBe("");
    const name = within(form).getByLabelText(/Display name/);
    await userEvent.clear(name);
    await userEvent.type(name, "Contoso Ltd");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved Contoso Ltd.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(edit);
    const sent = body(calls, "PATCH");
    expect(sent).not.toHaveProperty("clientSecret");
    expect(sent).toMatchObject({ displayName: "Contoso Ltd", tenantId: TENANT });
  });

  it("opens a provider's details from its name, with Edit (LP-5)", async () => {
    stubApi({ [`GET ${BASE}`]: [200, { providers: [provider(), HELM] }] });
    renderSite(<SiteSsoPage />);
    const name = await screen.findByRole("button", { name: "Contoso" });
    expect(name.getAttribute("data-slot")).toBe("console-row-name");
    await userEvent.click(name);
    const panel = await screen.findByRole("dialog", { name: "Contoso" });
    // A details view takes focus on its title.
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Contoso"));
    expect(document.activeElement).not.toBe(name);
    expect(within(panel).getByText("app-id")).toBeTruthy();
    expect(within(panel).getByText(TENANT)).toBeTruthy();
    await userEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    expect(await screen.findByRole("dialog", { name: "Edit Contoso" })).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // A Helm provider's details offer no Edit.
    await userEvent.click(screen.getByRole("button", { name: "Corp" }));
    const helm = await screen.findByRole("dialog", { name: "Corp" });
    expect(within(helm).queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("asks before turning a provider off", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [200, { providers: [provider({ enabled: true })] }],
      [`PATCH ${BASE}/p-1`]: [200, { provider: provider() }],
    });
    renderSite(<SiteSsoPage />);
    const off = await screen.findByRole("button", { name: "Turn off Contoso" });
    expect(off.getAttribute("data-variant")).toBe("danger");
    await userEvent.click(off);
    const text = await answerConfirm(/Turn off Contoso/, "Turn off");
    expect(text).toContain("sessions end now");
    expect(await screen.findByText("Contoso is off.")).toBeTruthy();
    expect(body(calls, "PATCH")).toEqual({ enabled: false });
  });

  it("deletes a provider after asking", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [
        [200, { providers: [provider()] }],
        [200, { providers: [] }],
      ],
      [`DELETE ${BASE}/p-1`]: [204],
    });
    renderSite(<SiteSsoPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Delete Contoso" }));
    await answerConfirm(/Delete Contoso/, "Delete");
    expect(await screen.findByText("Deleted Contoso.")).toBeTruthy();
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  });

  it("has no axe violations, list and panel", async () => {
    stubApi({ [`GET ${BASE}`]: [200, { providers: [provider(), HELM] }] });
    const { container } = renderSite(<SiteSsoPage />);
    await screen.findByRole("button", { name: "Edit Contoso" });
    await noAxeViolations(container);
    await userEvent.click(screen.getByRole("button", { name: "Edit Contoso" }));
    await noAxeViolations(await screen.findByRole("dialog", { name: "Edit Contoso" }));
  });
});

describe("Require single sign-on (KOBE-774)", () => {
  const SETTINGS = "/v1/site/sso/settings";
  const UNLINKED = { owners: 0, site_roles: 1, users: 7 };
  const enabledProvider = provider({ enabled: true });

  it("can't be turned on from a session that did not sign in with a provider", async () => {
    stubApi({
      [`GET ${BASE}`]: [200, { providers: [enabledProvider] }],
      [`GET ${SETTINGS}`]: [
        200,
        { require_sso: false, in_force: false, can_turn_on: false, unlinked: UNLINKED },
      ],
    });
    renderSite(<SiteSsoPage />);
    const toggle = await screen.findByRole("switch", { name: "Require single sign-on" });
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/sign in with an enabled identity provider/i)).toBeTruthy();
  });

  it("turns on after a confirmation that names the break-glass command", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [200, { providers: [enabledProvider] }],
      [`GET ${SETTINGS}`]: [
        [200, { require_sso: false, in_force: false, can_turn_on: true, unlinked: UNLINKED }],
        [200, { require_sso: true, in_force: true, can_turn_on: true, unlinked: UNLINKED }],
      ],
      [`PUT ${SETTINGS}`]: [
        200,
        { require_sso: true, in_force: true, can_turn_on: true, unlinked: UNLINKED },
      ],
    });
    renderSite(<SiteSsoPage />);
    await userEvent.click(await screen.findByRole("switch", { name: "Require single sign-on" }));
    const text = await answerConfirm(/Require single sign-on\?/, "Require single sign-on");
    expect(text).toContain("kaiju sso allow-local-sign-in");
    // Who would be stranded, in numbers (review H1).
    expect(text).toMatch(/7 active accounts have no linked/);
    expect(text).toMatch(/1 of them holds a site role/);
    expect(text).toMatch(/password/i);
    expect(body(calls, "PUT")).toEqual({ requireSso: true });
    expect(await screen.findByText(/Single sign-on is now required/)).toBeTruthy();
  });

  it("turns off after a confirmation", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [200, { providers: [enabledProvider] }],
      [`GET ${SETTINGS}`]: [
        200,
        { require_sso: true, in_force: true, can_turn_on: true, unlinked: UNLINKED },
      ],
      [`PUT ${SETTINGS}`]: [
        200,
        { require_sso: false, in_force: false, can_turn_on: true, unlinked: UNLINKED },
      ],
    });
    renderSite(<SiteSsoPage />, "owner");
    await userEvent.click(await screen.findByRole("switch", { name: "Require single sign-on" }));
    await answerConfirm(/Stop requiring single sign-on\?/, "Stop requiring");
    expect(body(calls, "PUT")).toEqual({ requireSso: false });
  });

  it("only the Owner can turn it off", async () => {
    stubApi({
      [`GET ${BASE}`]: [200, { providers: [enabledProvider] }],
      [`GET ${SETTINGS}`]: [
        200,
        { require_sso: true, in_force: true, can_turn_on: true, unlinked: UNLINKED },
      ],
    });
    renderSite(<SiteSsoPage />, "admin");
    const toggle = await screen.findByRole("switch", { name: "Require single sign-on" });
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Only the Owner can turn this off/)).toBeTruthy();
  });

  it("says when it is stored on but not in force", async () => {
    stubApi({
      [`GET ${BASE}`]: [200, { providers: [] }],
      [`GET ${SETTINGS}`]: [
        200,
        { require_sso: true, in_force: false, can_turn_on: false, unlinked: UNLINKED },
      ],
    });
    renderSite(<SiteSsoPage />);
    expect(await screen.findByText(/not in force/i)).toBeTruthy();
  });
});

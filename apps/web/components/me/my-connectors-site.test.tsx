// @vitest-environment happy-dom
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browserNavigation } from "../../lib/admin/api/team/connector-grants";
import { answerConfirm, forbidNativeConfirm, renderTeam, stubApi } from "../admin/testing";
import { MyConnectorsPage } from "./my-connectors-page";

/** KOBE-934: Site-level credentials on My connectors ("For all Workspaces"). */
const TEAM_CONNECTORS = "/v1/team/connectors";
const GRANTS = "/v1/connector-grants";
const SITE = "/v1/site-credentials";
const MEMBER = { role: "member", permissions: ["team.chat"] } as const;
const GIT = {
  "GET /v1/team/git/connections": [
    200,
    { connections: [], site: { enabled: true }, limit: 5, envelope_configured: true },
  ],
} as const;
const KEY = "sk-live-0123456789abcdef";
const AUTHORIZE = "https://auth.massive.example/authorize?client_id=x&state=s";
const connector = (over: Record<string, unknown> = {}) => ({
  id: "c-1",
  name: "jira",
  auth_kind: "api_key",
  credential_source: "member",
  site_key_ready: false,
  status: "active",
  icon_url: null,
  enabled: true,
  exposure: "all",
  enabled_tools: [],
  tools: [],
  member_site_credentials: true,
  ...over,
});
const grant = {
  connector_id: "c-1",
  hint: "…cdef",
  kind: "api_key",
  created_at: "2026-10-05T10:00:00Z",
  updated_at: "2026-10-05T10:00:00Z",
};
const siteCred = (over: Record<string, unknown> = {}) => ({
  connector_id: "c-1",
  hint: "…9xyz",
  kind: "api_key",
  expires_at: null,
  refreshable: false,
  created_at: "2026-12-09T10:00:00Z",
  updated_at: "2026-12-09T10:00:00Z",
  ...over,
});

let assign: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  forbidNativeConfirm();
  assign = vi.spyOn(browserNavigation, "assign").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const card = (name = "jira") => within(screen.getByRole("article", { name }));
const siteRow = (name = "jira") =>
  within(card(name).getByRole("region", { name: `For all Workspaces: ${name}` }));
const workspaceRow = (name = "jira") =>
  within(card(name).getByRole("region", { name: `This Workspace: ${name}` }));

function routes(
  over: { connectors?: unknown[]; grants?: unknown; site?: unknown } = {},
  extra: Record<string, unknown> = {},
) {
  return stubApi({
    ...GIT,
    [`GET ${TEAM_CONNECTORS}`]: [200, { connectors: over.connectors ?? [connector()] }],
    [`GET ${GRANTS}`]: (over.grants ?? [200, { grants: [] }]) as never,
    [`GET ${SITE}`]: (over.site ?? [200, { credentials: [] }]) as never,
    ...(extra as Record<string, never>),
  });
}

describe("API keys for all Workspaces", () => {
  it("shows a Site row and a Workspace row, each with its own key field", async () => {
    routes();
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "jira" });
    expect(siteRow().getByText("No key set")).toBeTruthy();
    expect(siteRow().getByLabelText("API key for all Workspaces")).toBeTruthy();
    expect(workspaceRow().getByText("No key added")).toBeTruthy();
    expect(workspaceRow().getByLabelText("API key")).toBeTruthy();
  });

  it("sets a Site key with the new PUT, never keeping the key on the page", async () => {
    const calls = routes(
      {
        site: [
          [200, { credentials: [] }],
          [200, { credentials: [siteCred()] }],
        ],
      },
      { [`PUT ${SITE}/c-1`]: [201, { credential: siteCred() }] },
    );
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "jira" });
    const input = siteRow().getByLabelText("API key for all Workspaces") as HTMLInputElement;
    expect(input.type).toBe("password");
    await userEvent.type(input, KEY);
    await userEvent.click(siteRow().getByRole("button", { name: "Set key for all Workspaces" }));
    expect(await screen.findByText("Key set for all Workspaces.")).toBeTruthy();
    expect(await siteRow().findByText(/Key ending …9xyz/)).toBeTruthy();
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.url).toBe(`${SITE}/c-1`);
    expect(JSON.parse(String(put?.body))).toEqual({ api_key: KEY });
    expect(document.body.textContent).not.toContain(KEY);
    // No Workspace key: the Site key is what runs here use.
    expect(workspaceRow().getByText("Using your Site credential.")).toBeTruthy();
  });

  it("replaces and removes a Site key after confirming", async () => {
    const calls = routes(
      {
        site: [
          [200, { credentials: [siteCred()] }],
          [200, { credentials: [siteCred()] }],
          [200, { credentials: [] }],
        ],
      },
      {
        [`PUT ${SITE}/c-1`]: [200, { credential: siteCred() }],
        [`DELETE ${SITE}/c-1`]: [204],
      },
    );
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByText(/Key ending …9xyz/);
    await userEvent.type(siteRow().getByLabelText("API key for all Workspaces"), KEY);
    await userEvent.click(
      siteRow().getByRole("button", { name: "Replace key for all Workspaces" }),
    );
    await screen.findByText("Key replaced for all Workspaces.");
    await userEvent.click(siteRow().getByRole("button", { name: "Remove key for all Workspaces" }));
    expect(
      await answerConfirm("Remove your key for jira in all Workspaces?", "Remove key"),
    ).toMatch(/Workspaces without their own key/);
    expect(await screen.findByText("Key removed from all Workspaces.")).toBeTruthy();
    expect(await siteRow().findByText("No key set")).toBeTruthy();
    expect(calls.some((c) => c.method === "DELETE" && c.url === `${SITE}/c-1`)).toBe(true);
  });

  it("shows the server's sentence when the key cannot be stored", async () => {
    routes(
      {},
      {
        [`PUT ${SITE}/c-1`]: [
          409,
          { code: "provided_by_site", message: "Your organization provides this key." },
        ],
      },
    );
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "jira" });
    await userEvent.type(siteRow().getByLabelText("API key for all Workspaces"), KEY);
    await userEvent.click(siteRow().getByRole("button", { name: "Set key for all Workspaces" }));
    expect(await screen.findByText("Your organization provides this key.")).toBeTruthy();
  });
});

describe("which credential applies here", () => {
  it("says the Workspace key overrides the Site key", async () => {
    routes({ grants: [200, { grants: [grant] }], site: [200, { credentials: [siteCred()] }] });
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "jira" });
    expect(
      workspaceRow().getByText(
        "Your Workspace credential is used here (it overrides your Site credential).",
      ),
    ).toBeTruthy();
    expect(card().queryByRole("button", { name: /Use this for all Workspaces/ })).toBeNull();
  });

  it("says this Workspace needs its own credential when the switch is off", async () => {
    routes({
      connectors: [connector({ member_site_credentials: false })],
      site: [200, { credentials: [siteCred()] }],
    });
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "jira" });
    expect(workspaceRow().getByText("This Workspace needs its own credential.")).toBeTruthy();
    expect(workspaceRow().queryByText("Using your Site credential.")).toBeNull();
  });

  it("has no Site row for a connector whose key the organization provides", async () => {
    routes({ connectors: [connector({ credential_source: "site", site_key_ready: true })] });
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "jira" });
    expect(card().queryByRole("region", { name: /For all Workspaces/ })).toBeNull();
  });
});

describe("Use this for all Workspaces (promote)", () => {
  it("copies the Workspace key to Site level, then removes the copy here on Yes", async () => {
    const calls = routes(
      {
        grants: [
          [200, { grants: [grant] }],
          [200, { grants: [] }],
        ],
        site: [
          [200, { credentials: [] }],
          [200, { credentials: [siteCred({ hint: "…cdef" })] }],
        ],
      },
      {
        [`POST ${SITE}/c-1/promote`]: [201, { credential: siteCred({ hint: "…cdef" }) }],
        [`DELETE ${GRANTS}/c-1`]: [204],
      },
    );
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "jira" });
    await userEvent.click(
      workspaceRow().getByRole("button", { name: "Use this for all Workspaces" }),
    );
    expect(await answerConfirm("Remove the copy in this Workspace?", "Remove copy")).toMatch(
      /all your Workspaces/,
    );
    expect(await screen.findByText("Removed the copy in this Workspace.")).toBeTruthy();
    expect(await workspaceRow().findByText("Using your Site credential.")).toBeTruthy();
    const posted = calls.find((c) => c.method === "POST");
    expect(posted?.url).toBe(`${SITE}/c-1/promote`);
    expect(calls.some((c) => c.method === "DELETE" && c.url === `${GRANTS}/c-1`)).toBe(true);
  });

  it("keeps the Workspace copy on No", async () => {
    const calls = routes(
      {
        grants: [200, { grants: [grant] }],
        site: [
          [200, { credentials: [] }],
          [200, { credentials: [siteCred({ hint: "…cdef" })] }],
        ],
      },
      { [`POST ${SITE}/c-1/promote`]: [201, { credential: siteCred({ hint: "…cdef" }) }] },
    );
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "jira" });
    await userEvent.click(
      workspaceRow().getByRole("button", { name: "Use this for all Workspaces" }),
    );
    await answerConfirm("Remove the copy in this Workspace?", "Keep it");
    expect(await screen.findByText("Copied to all Workspaces.")).toBeTruthy();
    expect(
      await workspaceRow().findByText(
        "Your Workspace credential is used here (it overrides your Site credential).",
      ),
    ).toBeTruthy();
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("asks nothing when the copy fails", async () => {
    routes(
      { grants: [200, { grants: [grant] }] },
      {
        [`POST ${SITE}/c-1/promote`]: [
          409,
          { code: "site_credential_exists", message: "You already have a Site credential." },
        ],
      },
    );
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "jira" });
    await userEvent.click(
      workspaceRow().getByRole("button", { name: "Use this for all Workspaces" }),
    );
    expect(await screen.findByText("You already have a Site credential.")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("Use this for all Workspaces with an OAuth sign-in (moves it)", () => {
  const massive = connector({ id: "c-2", name: "massive", auth_kind: "oauth" });
  const oauthGrant = { ...grant, connector_id: "c-2", kind: "oauth", hint: "••••" };
  const moved = siteCred({ connector_id: "c-2", kind: "oauth", hint: "••••" });

  it("says it moves the sign-in before doing it, and asks nothing after", async () => {
    const calls = routes(
      {
        connectors: [massive],
        grants: [
          [200, { grants: [oauthGrant] }],
          [200, { grants: [] }],
        ],
        site: [
          [200, { credentials: [] }],
          [200, { credentials: [moved] }],
        ],
      },
      { [`POST ${SITE}/c-2/promote`]: [201, { credential: moved, moved: true }] },
    );
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "massive" });
    await userEvent.click(
      workspaceRow("massive").getByRole("button", { name: "Use this for all Workspaces" }),
    );
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    expect(await answerConfirm("Move your sign-in to all Workspaces?", "Move it")).toMatch(
      /removed from this Workspace/,
    );
    expect(await screen.findByText("Moved to all Workspaces.")).toBeTruthy();
    expect(screen.queryByText("Remove the copy in this Workspace?")).toBeNull();
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("does nothing when the member cancels", async () => {
    const calls = routes({ connectors: [massive], grants: [200, { grants: [oauthGrant] }] });
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "massive" });
    await userEvent.click(
      workspaceRow("massive").getByRole("button", { name: "Use this for all Workspaces" }),
    );
    await answerConfirm("Move your sign-in to all Workspaces?", "Cancel");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});

describe("OAuth for all Workspaces", () => {
  const massive = connector({ id: "c-2", name: "massive", auth_kind: "oauth" });
  const oauthCred = (over: Record<string, unknown> = {}) =>
    siteCred({ connector_id: "c-2", kind: "oauth", hint: "••••", refreshable: true, ...over });

  it("signs in at Site level with the new start and sends the browser on", async () => {
    const calls = routes(
      { connectors: [massive] },
      { [`POST ${SITE}/c-2/oauth/start`]: [200, { authorization_url: AUTHORIZE }] },
    );
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "massive" });
    expect(siteRow("massive").getByText("Not signed in")).toBeTruthy();
    await userEvent.click(
      siteRow("massive").getByRole("button", { name: "Sign in to massive for all Workspaces" }),
    );
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(AUTHORIZE));
    const post = calls.find((c) => c.method === "POST");
    expect(post?.url).toBe(`${SITE}/c-2/oauth/start`);
    expect(JSON.parse(String(post?.body))).toEqual({});
  });

  it("shows a Site sign-in with Sign in again and Remove", async () => {
    const calls = routes(
      {
        connectors: [massive],
        site: [
          [200, { credentials: [oauthCred()] }],
          [200, { credentials: [] }],
        ],
      },
      { [`DELETE ${SITE}/c-2`]: [204] },
    );
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "massive" });
    expect(siteRow("massive").getByText("Signed in")).toBeTruthy();
    expect(
      siteRow("massive").getByRole("button", {
        name: "Sign in again to massive for all Workspaces",
      }),
    ).toBeTruthy();
    expect(workspaceRow("massive").getByText("Using your Site credential.")).toBeTruthy();
    await userEvent.click(
      siteRow("massive").getByRole("button", {
        name: "Remove sign-in to massive for all Workspaces",
      }),
    );
    await answerConfirm("Remove your sign-in to massive in all Workspaces?", "Remove sign-in");
    expect(await siteRow("massive").findByText("Not signed in")).toBeTruthy();
    expect(calls.some((c) => c.method === "DELETE" && c.url === `${SITE}/c-2`)).toBe(true);
  });

  it("says a Site sign-in expired only when Kaiju cannot renew it", async () => {
    routes({
      connectors: [massive],
      site: [
        200,
        {
          credentials: [
            oauthCred({
              expires_at: new Date(Date.now() - 60_000).toISOString(),
              refreshable: false,
            }),
          ],
        },
      ],
    });
    renderTeam(<MyConnectorsPage />, MEMBER);
    await screen.findByRole("article", { name: "massive" });
    expect(siteRow("massive").getByText("Sign-in expired, sign in again")).toBeTruthy();
  });
});

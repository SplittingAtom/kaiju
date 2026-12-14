// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { must } from "../../lib/testing/must";
import { forbidNativeConfirm, answerConfirm, renderTeam, stubApi } from "../admin/testing";
import { MyConnectorsPage } from "./my-connectors-page";

const TEAM_CONNECTORS = "/v1/team/connectors";
const GRANTS = "/v1/connector-grants";
const MEMBER = { role: "member", permissions: ["team.chat"] } as const;
/** The page's Git organizations section (KOBE-761) loads its own list. */
const GIT = {
  "GET /v1/team/git/connections": [
    200,
    { connections: [], site: { enabled: true }, limit: 5, envelope_configured: true },
  ],
  // KOBE-934: the member's Site credentials (none here).
  "GET /v1/site-credentials": [200, { credentials: [] }],
} as const;
const KEY = "sk-live-0123456789abcdef";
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
  ...over,
});
const grant = {
  connector_id: "c-1",
  hint: "…cdef",
  created_at: "2026-10-05T10:00:00Z",
  updated_at: "2026-10-05T10:00:00Z",
};

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const card = (name: string) => within(screen.getByRole("dialog", { name }));

/** KOBE-999 (LP-6): a connector's forms open in a side panel from its name in the list. */
async function openConnector(name: string) {
  await userEvent.click(await screen.findByRole("button", { name }));
  return within(await screen.findByRole("dialog", { name }));
}

describe("My connectors: API keys (KOBE-105)", () => {
  it("lists only enabled, active api_key and oauth connectors", async () => {
    stubApi({
      ...GIT,
      [`GET ${TEAM_CONNECTORS}`]: [
        200,
        {
          connectors: [
            connector(),
            connector({ id: "c-2", name: "off", enabled: false }),
            connector({ id: "c-3", name: "oauthy", auth_kind: "oauth" }),
            connector({ id: "c-4", name: "gone", status: "disabled" }),
            connector({ id: "c-5", name: "open", auth_kind: "none" }),
          ],
        },
      ],
      [`GET ${GRANTS}`]: [200, { grants: [] }],
    });
    const { container } = renderTeam(<MyConnectorsPage />, MEMBER);
    expect(await screen.findByRole("heading", { name: "Connectors (2)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "jira" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "oauthy" })).toBeTruthy();
    for (const hidden of ["off", "gone", "open"])
      expect(screen.queryByRole("button", { name: hidden })).toBeNull();
    // LP-6: each scope's status in the list.
    const row = within(must(screen.getByRole("rowheader", { name: "jira" }).closest("tr")));
    expect(row.getAllByText("Not set")).toHaveLength(2);
    await expectNoAxeViolations(container);
    const name = screen.getByRole("button", { name: "jira" });
    await userEvent.click(name);
    const panel = within(await screen.findByRole("dialog", { name: "jira" }));
    expect(panel.getByText("No key added")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(name);
  });

  it("adds a key, clears the field and shows only the hint", async () => {
    const calls = stubApi({
      ...GIT,
      [`GET ${TEAM_CONNECTORS}`]: [200, { connectors: [connector()] }],
      [`GET ${GRANTS}`]: [
        [200, { grants: [] }],
        [200, { grants: [grant] }],
      ],
      [`PUT ${GRANTS}/c-1`]: [201, { grant }],
    });
    renderTeam(<MyConnectorsPage />, MEMBER);
    await openConnector("jira");
    const input = card("jira").getByLabelText("API key") as HTMLInputElement;
    expect(input.type).toBe("password");
    await userEvent.type(input, KEY);
    await userEvent.click(card("jira").getByRole("button", { name: "Add key" }));
    expect(await screen.findByText(/Key ending …cdef/)).toBeTruthy();
    const put = calls.find((c) => c.method === "PUT");
    expect(JSON.parse(String(put?.body))).toEqual({ api_key: KEY });
    expect((card("jira").getByLabelText("API key") as HTMLInputElement).value).toBe("");
    expect(document.body.textContent).not.toContain(KEY);
  });

  it("replaces and removes a key", async () => {
    const calls = stubApi({
      ...GIT,
      [`GET ${TEAM_CONNECTORS}`]: [200, { connectors: [connector()] }],
      [`GET ${GRANTS}`]: [
        [200, { grants: [grant] }],
        [200, { grants: [grant] }],
        [200, { grants: [] }],
      ],
      [`PUT ${GRANTS}/c-1`]: [200, { grant }],
      [`DELETE ${GRANTS}/c-1`]: [204],
    });
    renderTeam(<MyConnectorsPage />, MEMBER);
    await openConnector("jira");
    await screen.findByText(/Key ending …cdef/);
    await userEvent.type(card("jira").getByLabelText("API key"), KEY);
    await userEvent.click(card("jira").getByRole("button", { name: "Replace key" }));
    await screen.findByText("Key replaced.");
    await userEvent.click(card("jira").getByRole("button", { name: "Remove key" }));
    await answerConfirm("Remove your key for jira?", "Cancel");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await userEvent.click(card("jira").getByRole("button", { name: "Remove key" }));
    expect(await answerConfirm("Remove your key for jira?", "Remove key")).toMatch(
      /runs can't use it/,
    );
    expect(await screen.findByText("No key added")).toBeTruthy();
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
    await waitFor(() =>
      expect(document.activeElement).toBe(card("jira").getByLabelText("API key")),
    );
  });

  it("checks the key length before sending and never echoes it on error", async () => {
    const calls = stubApi({
      ...GIT,
      [`GET ${TEAM_CONNECTORS}`]: [200, { connectors: [connector()] }],
      [`GET ${GRANTS}`]: [200, { grants: [] }],
      [`PUT ${GRANTS}/c-1`]: [
        503,
        { code: "credentials_unavailable", message: "This site cannot store credentials yet." },
      ],
    });
    renderTeam(<MyConnectorsPage />, MEMBER);
    await openConnector("jira");
    await userEvent.type(card("jira").getByLabelText("API key"), "short");
    await userEvent.click(card("jira").getByRole("button", { name: "Add key" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    await userEvent.clear(card("jira").getByLabelText("API key"));
    await userEvent.type(card("jira").getByLabelText("API key"), KEY);
    await userEvent.click(card("jira").getByRole("button", { name: "Add key" }));
    expect(await screen.findByText(/cannot store credentials/)).toBeTruthy();
    expect(document.body.textContent).not.toContain(KEY);
  });

  it("says when no connector needs an account or a key", async () => {
    stubApi({
      ...GIT,
      [`GET ${TEAM_CONNECTORS}`]: [200, { connectors: [] }],
      [`GET ${GRANTS}`]: [200, { grants: [] }],
    });
    renderTeam(<MyConnectorsPage />, MEMBER);
    expect(
      await screen.findByText(/No connector in this workspace needs your own account or key/),
    ).toBeTruthy();
  });
});

describe("site-wide keys (KOBE-303)", () => {
  it("shows a connector whose key the organization provides, with nothing to enter", async () => {
    stubApi({
      ...GIT,
      [`GET ${TEAM_CONNECTORS}`]: [
        200,
        {
          connectors: [
            connector({
              id: "c-9",
              name: "catalyst",
              credential_source: "site",
              site_key_ready: true,
            }),
          ],
        },
      ],
      [`GET ${GRANTS}`]: [200, { grants: [] }],
    });
    renderTeam(<MyConnectorsPage />, MEMBER);
    await openConnector("catalyst");
    expect(card("catalyst").getByText(/Provided by your organization/)).toBeTruthy();
    expect(card("catalyst").queryByLabelText("API key")).toBeNull();
  });

  it("says the organization has not set its key yet while none is usable (KOBE-449)", async () => {
    stubApi({
      ...GIT,
      [`GET ${TEAM_CONNECTORS}`]: [
        200,
        { connectors: [connector({ id: "c-9", name: "catalyst", credential_source: "site" })] },
      ],
      [`GET ${GRANTS}`]: [200, { grants: [] }],
    });
    renderTeam(<MyConnectorsPage />, MEMBER);
    await openConnector("catalyst");
    expect(card("catalyst").queryByText(/Provided by your organization/)).toBeNull();
    expect(card("catalyst").getByText(/has not set it yet/)).toBeTruthy();
    expect(card("catalyst").queryByLabelText("API key")).toBeNull();
  });
});

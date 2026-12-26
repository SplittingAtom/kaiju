// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNoAxeViolations } from "../../../lib/testing/axe";
import { forbidNativeConfirm, renderTeam, stubApi } from "../testing";
import { TeamConnectorsPage } from "./connectors-page";

/**
 * KOBE-1122 (CR-3): a connector's resources are on in a Workspace that enabled it once a Site
 * admin turned them on; a Workspace admin can turn them off (and on again) on its card.
 */
const BASE = "/v1/team/connectors";
const RESOURCES = "/v1/connector-resources";
const MANAGE = ["team.connectors.manage"];
const connector = (over: Record<string, unknown> = {}) => ({
  id: "c-1",
  name: "jira",
  auth_kind: "api_key",
  status: "active",
  icon_url: null,
  enabled: true,
  exposure: "read_only",
  enabled_tools: [],
  tools: [],
  ...over,
});
const resources = (over: Record<string, unknown> = {}) => ({
  connectors: [
    { connector_id: "c-1", connector_name: "jira", site_enabled: true, enabled: true, ...over },
  ],
});
const toggle = () => screen.getByRole("switch", { name: "Agents may read its resources" });

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Workspace resources switch (CR-3)", () => {
  it("is on by default for an enabled connector the Site allows, and passes axe", async () => {
    stubApi({
      [`GET ${BASE}`]: [200, { connectors: [connector()] }],
      [`GET ${RESOURCES}`]: [200, resources()],
    });
    renderTeam(<TeamConnectorsPage />, { permissions: MANAGE });
    const card = await screen.findByRole("article", { name: "jira" });
    await within(card).findByRole("switch", { name: "Agents may read its resources" });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(toggle()).toHaveProperty("disabled", false);
    await expectNoAxeViolations(card);
  });

  it("is not shown while the Site has not turned resources on, or the connector is off", async () => {
    stubApi({
      [`GET ${BASE}`]: [
        200,
        { connectors: [connector(), connector({ id: "c-2", name: "wiki", enabled: false })] },
      ],
      [`GET ${RESOURCES}`]: [200, resources({ site_enabled: false })],
    });
    renderTeam(<TeamConnectorsPage />, { permissions: MANAGE });
    await screen.findByRole("article", { name: "jira" });
    await waitFor(() => expect(screen.queryByRole("switch", { name: /resources/ })).toBeNull());
  });

  it("turns resources off for the Workspace", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [200, { connectors: [connector()] }],
      [`GET ${RESOURCES}`]: [
        [200, resources()],
        [200, resources({ enabled: false })],
      ],
      [`PUT ${RESOURCES}/c-1`]: [200, { enabled: false }],
    });
    renderTeam(<TeamConnectorsPage />, { permissions: MANAGE });
    await userEvent.click(
      await screen.findByRole("switch", { name: "Agents may read its resources" }),
    );
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const put = calls.find((c) => c.method === "PUT");
    expect(JSON.parse(String(put?.body))).toEqual({ enabled: false });
    expect(put?.headers.get("x-kaiju-team") ?? put?.headers.get("x-kobe-team")).toBe("t-1");
    expect(await screen.findByText(/no longer read the resources of jira/)).toBeTruthy();
    await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("false"));
  });

  it("is read-only without team.connectors.manage", async () => {
    stubApi({
      [`GET ${BASE}`]: [200, { connectors: [connector()] }],
      [`GET ${RESOURCES}`]: [200, resources()],
    });
    renderTeam(<TeamConnectorsPage />, { permissions: [] });
    await screen.findByRole("switch", { name: "Agents may read its resources" });
    expect(toggle()).toHaveProperty("disabled", true);
  });
});

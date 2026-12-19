// @vitest-environment happy-dom
import axe from "axe-core";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogInstallsSection } from "./team/skill-editor/catalog-installs-section";
import { TeamConnectorsPage } from "./team/connectors-page";
import { forbidNativeConfirm, renderTeam, stubApi } from "./testing";

/**
 * KOBE-1019 (Skills over MCP MS-D): a Workspace admin sees the skills that came with a connector
 * apart from catalog installs, can only turn one off here (with an optional reason) and on again,
 * and sees a name conflict on its row; turning a connector on says how many skills it adds.
 */
beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function noAxeViolations() {
  const result = await axe.run(document.body, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    rules: { "color-contrast": { enabled: false } },
  });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const skill = (over: Record<string, unknown>) => ({
  skillId: "cs-1",
  name: "hubspot-crm-report",
  skillName: "crm-report",
  connector: { id: "c-1", name: "HubSpot" },
  semver: "1.0.0",
  state: "on",
  optOut: null,
  ...over,
});
const INSTALLS = {
  installs: [],
  removedDefaults: [],
  connectorSkills: [
    skill({}),
    skill({
      skillId: "cs-2",
      name: "hubspot-weekly",
      skillName: "weekly",
      state: "off",
      optOut: { reason: "We have our own.", at: "2026-12-18T10:00:00.000Z" },
    }),
    skill({ skillId: "cs-3", name: "hubspot-notes", skillName: "notes", state: "name_conflict" }),
  ],
};

describe("Skills from connectors in the Workspace console (KOBE-1019)", () => {
  it("lists them with their connector, On by default, the opt-out and the conflict", async () => {
    stubApi({ "GET /v1/team/skills/installs": [200, INSTALLS] });
    renderTeam(<CatalogInstallsSection />, { permissions: [] });
    const table = await screen.findByRole("table", { name: "Skills from connectors" });
    expect(within(table).getByText("HubSpot · crm-report")).toBeTruthy();
    expect(within(table).getAllByText("From connector HubSpot")).toHaveLength(3);
    expect(within(table).getByText("On by default")).toBeTruthy();
    expect(within(table).getByText("Turned off in this Workspace")).toBeTruthy();
    expect(within(table).getByText("Reason: We have our own.")).toBeTruthy();
    expect(
      within(table).getByText(/Rename or archive this Workspace's hubspot-notes/),
    ).toBeTruthy();
    // No access or version controls, and nothing to press without the permission.
    expect(within(table).queryByRole("button")).toBeNull();
    await noAxeViolations();
  });

  it("turns one off with a reason and another on again", async () => {
    const calls = stubApi({
      "GET /v1/team/skills/installs": [200, INSTALLS],
      "POST /v1/team/skills/connector-skills/cs-1/turn-off": [200, { state: "off" }],
      "POST /v1/team/skills/connector-skills/cs-2/turn-on": [200, { state: "on" }],
    });
    renderTeam(<CatalogInstallsSection />, { permissions: ["team.skills.installs.manage"] });
    await screen.findByRole("table", { name: "Skills from connectors" });
    fireEvent.click(
      screen.getByRole("button", { name: "Turn off HubSpot · crm-report in this Workspace" }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Reason (optional)" }), {
      target: { value: "Not for us." },
    });
    await noAxeViolations();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await waitFor(() =>
      expect(calls.find((c) => c.url.endsWith("cs-1/turn-off"))?.body).toBe(
        JSON.stringify({ reason: "Not for us." }),
      ),
    );
    await screen.findByText("Turned off HubSpot · crm-report in this Workspace.");
    fireEvent.click(screen.getByRole("button", { name: "Turn on HubSpot · weekly again" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("cs-2/turn-on"))).toBe(true));
  });
});

describe("Turning a connector on says what it brings (KOBE-1019)", () => {
  const connector = (over: Record<string, unknown>) => ({
    id: "c-1",
    name: "hubspot",
    auth_kind: "none",
    status: "active",
    icon_url: null,
    enabled: false,
    exposure: null,
    enabled_tools: [],
    tools: [],
    skills: 3,
    ...over,
  });

  it("says it also adds its skills, and that they leave with it", async () => {
    stubApi({ "GET /v1/team/connectors": [200, { connectors: [connector({})] }] });
    renderTeam(<TeamConnectorsPage />);
    const card = within(await screen.findByRole("article", { name: "hubspot" }));
    expect(card.getByText("Also adds 3 skills from this connector.")).toBeTruthy();
    await noAxeViolations();
  });

  it("names the skills it came with once enabled", async () => {
    stubApi({
      "GET /v1/team/connectors": [
        200,
        { connectors: [connector({ enabled: true, exposure: "all", skills: 1 })] },
      ],
    });
    renderTeam(<TeamConnectorsPage />);
    const card = within(await screen.findByRole("article", { name: "hubspot" }));
    expect(card.getByText(/Comes with 1 skill from this connector/)).toBeTruthy();
  });
});

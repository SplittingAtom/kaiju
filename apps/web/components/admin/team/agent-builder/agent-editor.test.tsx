// @vitest-environment happy-dom
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { AGENT, READ, useAgentBuilderStubs } from "../../agent-builder-pages.test-helpers";
import { renderTeam, stubApi } from "../../testing";
import { AgentBuilderPage } from "./agent-builder-page";

/**
 * The shared agent editor (KOBE-1031, spec AB-11, AB-12): Overview, Instructions, Capabilities,
 * Test and History as one keyboard tablist, at full width on the Agents page and at column width
 * beside a chat, every field of the two-tab creator it replaces in its section.
 */
useAgentBuilderStubs();

const SECTIONS = ["Overview", "Instructions", "Capabilities", "Test", "History"];
const NEW_READ = {
  "GET /v1/team/models": READ["GET /v1/team/models"],
  "GET /v1/team/connectors": [200, { connectors: [] }],
  "GET /v1/me/skills/enablements": [200, { personal: [], team: [], catalog: [] }],
} as const;

const tabs = () =>
  within(screen.getByRole("tablist", { name: "Agent editor" }))
    .getAllByRole("tab")
    .map((t) => t.textContent);
const tab = (name: string) => screen.getByRole("tab", { name });
const panel = (name: string) => screen.getByRole("tabpanel", { name });

async function axeClean(container: HTMLElement) {
  const result = await axe.run(container, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    rules: { "color-contrast": { enabled: false } },
  });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

describe("five sections (AB-11)", () => {
  it("replaces the two tabs with Overview, Instructions, Capabilities, Test and History", async () => {
    stubApi(NEW_READ);
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "member", permissions: [] });
    expect(tabs()).toEqual(SECTIONS);
    expect(screen.queryByRole("tab", { name: "Identity" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Behaviour" })).toBeNull();
    expect(tab("Overview").getAttribute("aria-selected")).toBe("true");
  });

  it("puts every field of the creator in its section", async () => {
    stubApi(NEW_READ);
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "member", permissions: [] });
    const overview = panel("Overview");
    for (const label of ["Slug", "Name", "Role", "Description"]) {
      expect(within(overview).getByLabelText(label)).toBeTruthy();
    }
    expect(within(overview).getByRole("button", { name: /Icon/ })).toBeTruthy();
    await userEvent.click(tab("Instructions"));
    const instructions = panel("Instructions");
    for (const label of ["System prompt", "Conversation starters"]) {
      expect(within(instructions).getByLabelText(label)).toBeTruthy();
    }
    await userEvent.click(tab("Capabilities"));
    const capabilities = panel("Capabilities");
    for (const label of ["Model", "Approval mode"]) {
      expect(within(capabilities).getByLabelText(label)).toBeTruthy();
    }
    expect(within(capabilities).getByRole("group", { name: "Skills" })).toBeTruthy();
    expect(within(capabilities).getByRole("group", { name: "Connectors" })).toBeTruthy();
    expect(
      within(capabilities).getByRole("checkbox", { name: /Use only the listed skills/ }),
    ).toBeTruthy();
    // KOBE-1076: off until someone turns it on.
    const codemode = within(capabilities).getByRole<HTMLInputElement>("checkbox", {
      name: /^Codemode/,
    });
    expect(codemode.checked).toBe(false);
    await userEvent.click(codemode);
    expect(codemode.checked).toBe(true);
    // Create stays reachable from every section.
    expect(screen.getByRole("button", { name: "Create agent" })).toBeTruthy();
  });

  it("moves between sections from the keyboard (arrows, Home, End)", async () => {
    stubApi(NEW_READ);
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "member", permissions: [] });
    tab("Overview").focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(tab("Instructions").getAttribute("aria-selected")).toBe("true");
    await userEvent.keyboard("{End}");
    expect(tab("History").getAttribute("aria-selected")).toBe("true");
    await userEvent.keyboard("{Home}");
    expect(tab("Overview").getAttribute("aria-selected")).toBe("true");
  });

  it("says Test and History open once the agent exists", async () => {
    stubApi(NEW_READ);
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "member", permissions: [] });
    await userEvent.click(tab("Test"));
    expect(panel("Test").textContent).toMatch(/Create the agent to test it/);
    await userEvent.click(tab("History"));
    expect(panel("History").textContent).toMatch(/Create the agent to see its history/);
  });
});

describe("an existing agent", () => {
  it("shows owner and status in Overview, the test chat in Test and versions in History", async () => {
    stubApi(READ);
    renderTeam(<AgentBuilderPage agentId="a-1" />);
    const overview = await screen.findByRole("tabpanel", { name: "Overview" });
    await waitFor(() => expect(within(overview).getByText("Team")).toBeTruthy());
    expect(within(overview).getByText("Published v2")).toBeTruthy();
    await userEvent.click(tab("Test"));
    expect(within(panel("Test")).getByRole("button", { name: "Test chat" })).toBeTruthy();
    await userEvent.click(tab("History"));
    expect(
      await within(panel("History")).findByRole("heading", { name: "Version history" }),
    ).toBeTruthy();
    await userEvent.click(tab("Capabilities"));
    expect(within(panel("Capabilities")).getByRole("heading", { name: "Memory" })).toBeTruthy();
  });

  it("names a personal, never-published draft as such", async () => {
    stubApi({
      ...NEW_READ,
      "GET /v1/agents/a-1": [
        200,
        { agent: { ...AGENT, scope: "personal", currentVersion: null, status: "suspended" } },
      ],
      "GET /v1/agents/a-1/versions": [
        200,
        { current_version: null, versions: [], next_before: null },
      ],
    });
    renderTeam(<AgentBuilderPage agentId="a-1" scope="personal" />);
    const overview = await screen.findByRole("tabpanel", { name: "Overview" });
    expect(within(overview).getByText("Personal")).toBeTruthy();
    expect(within(overview).getByText(/^Draft, never published/)).toBeTruthy();
    expect(within(overview).getByText(/Suspended/)).toBeTruthy();
  });
});

describe("widths (AB-12)", () => {
  it("lays the fields out in two columns at full width and one beside a chat", async () => {
    stubApi(NEW_READ);
    const full = renderTeam(<AgentBuilderPage scope="personal" />, {
      role: "member",
      permissions: [],
    });
    const wide = full.container.querySelector("[data-agent-editor]");
    expect(wide?.getAttribute("data-agent-editor")).toBe("full");
    expect(wide?.querySelector(".md\\:grid-cols-2")).not.toBeNull();
    full.unmount();
    const column = renderTeam(<AgentBuilderPage scope="personal" width="column" />, {
      role: "member",
      permissions: [],
    });
    const narrow = column.container.querySelector("[data-agent-editor]");
    expect(narrow?.getAttribute("data-agent-editor")).toBe("column");
    expect(narrow?.querySelector(".md\\:grid-cols-2")).toBeNull();
    // The same sections either way.
    expect(tabs()).toEqual(SECTIONS);
  });
});

describe("accessibility", () => {
  for (const width of ["full", "column"] as const) {
    it(`has no axe violations in any section at ${width} width`, async () => {
      stubApi(READ);
      const { container } = renderTeam(<AgentBuilderPage agentId="a-1" width={width} />);
      await screen.findByRole("tabpanel", { name: "Overview" });
      for (const name of SECTIONS) {
        await userEvent.click(tab(name));
        await axeClean(container);
      }
    });
  }
});

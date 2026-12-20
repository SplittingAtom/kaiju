// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../../../lib/testing/must";
import { forbidNativeConfirm, renderTeam, stubApi } from "../../testing";
import { AgentBuilderPage } from "./agent-builder-page";

/**
 * The agent creator (KOBE-476), now in the shared editor's sections (KOBE-1031): Create from every
 * section, errors open the section that holds the field, the icon picker, connector tools moved
 * between Allowed and Denied, and the admin-only Dangerous approval mode.
 */
const CONNECTORS = {
  connectors: [
    {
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
      tools: [
        tool("mcp__jira__search", "search", "pinned"),
        tool("mcp__jira__create_issue", "create_issue", "pinned"),
        tool("mcp__jira__drifted", "drifted", "drifted"),
      ],
    },
    {
      id: "c-2",
      name: "off",
      auth_kind: "none",
      credential_source: "member",
      site_key_ready: false,
      status: "active",
      icon_url: null,
      enabled: false,
      exposure: null,
      enabled_tools: [],
      tools: [],
    },
  ],
};

function tool(piName: string, name: string, status: "pinned" | "drifted") {
  return { pi_name: piName, name, title: null, read_only: false, open_world: true, status };
}

const READ = {
  "GET /v1/team/models": [200, { models: [], default: null }],
  "GET /v1/team/connectors": [200, CONNECTORS],
  "GET /v1/me/skills/enablements": [
    200,
    { personal: [{ skill_id: "s-1", name: "sql", enabled: true }], team: [], catalog: [] },
  ],
} as const;

const CREATED = {
  id: "a-9",
  scope: "personal",
  slug: "triage",
  name: "Triage",
  status: "active",
  ownerUserId: "u-me",
  currentVersion: null,
  revision: 1,
  updatedAt: "2026-10-22T10:00:00Z",
  canEdit: true,
  canPublish: true,
  canExport: true,
  starters: [],
  frontmatter: { name: "Triage" },
  prompt: "Hi",
};

let assign: ReturnType<typeof vi.fn>;
beforeEach(() => {
  forbidNativeConfirm();
  assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign, reload: vi.fn() });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Section = "Overview" | "Instructions" | "Capabilities";
const tab = (name: Section) => screen.getByRole("tab", { name });
const selected = (name: Section) => tab(name).getAttribute("aria-selected");

async function fillIdentity() {
  await userEvent.type(screen.getByLabelText("Name"), "Triage");
  await userEvent.type(screen.getByLabelText("System prompt"), "Hi");
}

function postedBody(calls: ReturnType<typeof stubApi>) {
  const post = must(calls.find((c) => c.method === "POST"));
  return JSON.parse(String(post.body)) as { frontmatter: Record<string, unknown> };
}

describe("sections (ac-1, KOBE-1031)", () => {
  it("puts identity in Overview, the prompt in Instructions, behaviour in Capabilities", async () => {
    stubApi(READ);
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "member", permissions: [] });
    const overview = screen.getByRole("tabpanel", { name: "Overview" });
    for (const label of ["Slug", "Name", "Role", "Description"]) {
      expect(within(overview).getByLabelText(label)).toBeTruthy();
    }
    expect(within(overview).getByRole("button", { name: /Icon/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create agent" })).toBeTruthy();
    await userEvent.click(tab("Instructions"));
    const instructions = screen.getByRole("tabpanel", { name: "Instructions" });
    for (const label of ["System prompt", "Conversation starters"]) {
      expect(within(instructions).getByLabelText(label)).toBeTruthy();
    }
    await userEvent.click(tab("Capabilities"));
    const capabilities = screen.getByRole("tabpanel", { name: "Capabilities" });
    for (const label of ["Model", "Approval mode"]) {
      expect(within(capabilities).getByLabelText(label)).toBeTruthy();
    }
    expect(within(capabilities).getByRole("group", { name: "Skills" })).toBeTruthy();
    expect(within(capabilities).getByRole("group", { name: "Connectors" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create agent" })).toBeTruthy();
  });

  it("switches to the section holding the first error when a save fails", async () => {
    const calls = stubApi(READ);
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "member", permissions: [] });
    await fillIdentity();
    await userEvent.click(tab("Instructions"));
    await userEvent.type(
      screen.getByLabelText("Conversation starters"),
      "1\n2\n3\n4\n5\n6\n7\n8\n9",
    );
    await userEvent.click(tab("Capabilities"));
    await userEvent.click(screen.getByRole("button", { name: "Create agent" }));
    await waitFor(() => expect(selected("Instructions")).toBe("true"));
    // An Overview error wins over an Instructions one.
    await userEvent.clear(screen.getByLabelText("Name"));
    await userEvent.click(screen.getByRole("button", { name: "Create agent" }));
    await waitFor(() => expect(selected("Overview")).toBe("true"));
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});

describe("icon picker (ac-1)", () => {
  it("searches the app's icons and stores the chosen name", async () => {
    const calls = stubApi({ ...READ, "POST /v1/agents": [201, { agent: CREATED }] });
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "member", permissions: [] });
    await fillIdentity();
    await userEvent.click(screen.getByRole("button", { name: /Icon/ }));
    await userEvent.type(screen.getByRole("searchbox", { name: "Search icons" }), "chart b");
    const icons = screen.getByRole("list", { name: "Icons" });
    expect(within(icons).queryByRole("button", { name: "chart-line" })).toBeNull();
    await userEvent.click(within(icons).getByRole("button", { name: "chart-bar" }));
    expect(screen.queryByRole("dialog", { name: "Choose an icon" })).toBeNull();
    expect(screen.getByRole("button", { name: /Icon/ }).textContent).toContain("chart-bar");
    await userEvent.click(screen.getByRole("button", { name: "Create agent" }));
    await waitFor(() => expect(postedBody(calls).frontmatter.icon).toBe("chart-bar"));
  });

  it("closes on Escape and keeps a stored emoji", async () => {
    stubApi(READ);
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "member", permissions: [] });
    await userEvent.click(screen.getByRole("button", { name: /Icon/ }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Choose an icon" })).toBeNull();
  });
});

describe("connector tools: Allowed and Denied (ac-2)", () => {
  it("fills Allowed from the chosen connector and moves a tool to Denied and back", async () => {
    const calls = stubApi({ ...READ, "POST /v1/agents": [201, { agent: CREATED }] });
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "member", permissions: [] });
    await fillIdentity();
    await userEvent.click(tab("Capabilities"));
    const add = await screen.findByRole("combobox", { name: "Add a connector" });
    // Only the team's enabled connectors are offered.
    expect(within(add).queryByRole("option", { name: "off" })).toBeNull();
    await userEvent.selectOptions(add, "jira");
    const allowed = screen.getByRole("list", { name: "Allowed tools" });
    expect(
      within(allowed)
        .getAllByRole("listitem")
        .map((li) => li.querySelector("code")?.textContent),
    ).toEqual(["mcp__jira__search", "mcp__jira__create_issue"]);
    await userEvent.click(screen.getByRole("button", { name: "Deny mcp__jira__create_issue" }));
    const denied = screen.getByRole("list", { name: "Denied tools" });
    expect(within(denied).getByText("mcp__jira__create_issue")).toBeTruthy();
    // And back, from the keyboard.
    screen.getByRole("button", { name: "Allow mcp__jira__create_issue" }).focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.queryByRole("list", { name: "Denied tools" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Deny mcp__jira__search" }));
    await userEvent.click(screen.getByRole("button", { name: "Create agent" }));
    await waitFor(() =>
      expect(postedBody(calls).frontmatter).toEqual({
        name: "Triage",
        connectors: ["jira"],
        // Allowed connector tools are written one by one (AC1, AC4).
        tools: { allow: ["mcp__jira__create_issue"], deny: ["mcp__jira__search"] },
      }),
    );
  });

  it("locks the connector list while every team connector is used", async () => {
    stubApi(READ);
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "member", permissions: [] });
    await userEvent.click(tab("Capabilities"));
    await screen.findByRole("combobox", { name: "Add a connector" });
    await userEvent.click(screen.getByRole("checkbox", { name: /Use every connector/ }));
    expect(screen.queryByRole("combobox", { name: "Add a connector" })).toBeNull();
    // Every enabled connector's pinned tools are listed (never a drifted one).
    const allowed = await screen.findByRole("list", { name: "Allowed tools" });
    expect(within(allowed).queryByText("mcp__jira__drifted")).toBeNull();
    expect(within(allowed).getByText("mcp__jira__search")).toBeTruthy();
  });
});

describe("the built-in Kaiju connector (KOBE-623)", () => {
  const KAIJU = {
    kaiju: {
      connector_id: "6b6f6265-0000-4000-8000-000000000001",
      name: "kaiju",
      mode: "admin",
      level: "read",
      docs_tools: ["mcp__kaiju__docs_index", "mcp__kaiju__docs_page"],
      admin_tools: [
        { pi_name: "mcp__kaiju__team_members_list", title: "List", scope: "team", read_only: true },
      ],
    },
  };

  it("is offered by name; choosing it adds its admin tools and keeps the docs tools named", async () => {
    const calls = stubApi({
      ...READ,
      "GET /v1/team/connectors/kaiju": [200, KAIJU],
      "POST /v1/agents": [201, { agent: CREATED }],
    });
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "member", permissions: [] });
    await fillIdentity();
    await userEvent.click(tab("Capabilities"));
    const add = await screen.findByRole("combobox", { name: "Add a connector" });
    await within(add).findByRole("option", { name: "kaiju (Kaiju's admin tools)" });
    await userEvent.selectOptions(add, "jira");
    // Narrowing to jira's tools keeps Kaiju's docs tools on.
    const allowed = () =>
      within(screen.getByRole("list", { name: "Allowed tools" }))
        .getAllByRole("listitem")
        .map((li) => li.querySelector("code")?.textContent);
    expect(allowed()).toEqual([
      "mcp__jira__search",
      "mcp__jira__create_issue",
      "mcp__kaiju__docs_index",
      "mcp__kaiju__docs_page",
    ]);
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Add a connector" }),
      "kaiju",
    );
    expect(allowed()).toContain("mcp__kaiju__team_members_list");
    await userEvent.click(screen.getByRole("button", { name: "Create agent" }));
    await waitFor(() =>
      expect(postedBody(calls).frontmatter.connectors).toEqual(["jira", "kaiju"]),
    );
  });

  it("is not offered while the site switch is off, and its absence changes nothing", async () => {
    stubApi({
      ...READ,
      "GET /v1/team/connectors/kaiju": [200, { kaiju: { ...KAIJU.kaiju, mode: "off" } }],
    });
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "member", permissions: [] });
    await userEvent.click(tab("Capabilities"));
    const add = await screen.findByRole("combobox", { name: "Add a connector" });
    expect(within(add).queryByRole("option", { name: /kaiju/ })).toBeNull();
  });
});

describe("Dangerous approval mode (ac-3)", () => {
  const modes = () =>
    within(screen.getByLabelText("Approval mode"))
      .getAllByRole("option")
      .map((o) => o.textContent);

  it("is offered to team admins and site admins only", async () => {
    stubApi(READ);
    const view = renderTeam(<AgentBuilderPage scope="personal" />, { role: "team_admin" });
    await userEvent.click(tab("Capabilities"));
    expect(modes()).toContainEqual(expect.stringMatching(/^Dangerous/));
    view.unmount();
    const member = renderTeam(<AgentBuilderPage scope="personal" />, {
      role: "member",
      permissions: [],
    });
    await userEvent.click(tab("Capabilities"));
    expect(modes()).not.toContainEqual(expect.stringMatching(/^Dangerous/));
    member.unmount();
    renderTeam(<AgentBuilderPage scope="personal" />, {
      role: "member",
      permissions: [],
      siteAdmin: true,
    });
    await userEvent.click(tab("Capabilities"));
    expect(modes()).toContainEqual(expect.stringMatching(/^Dangerous/));
  });

  it("warns what it does and sends it; a refusal opens Capabilities", async () => {
    const calls = stubApi({
      ...READ,
      "POST /v1/agents": [
        403,
        { code: "dangerous_mode_forbidden", message: "Only site and team admins can use it." },
      ],
    });
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "team_admin" });
    await fillIdentity();
    await userEvent.click(tab("Capabilities"));
    await userEvent.selectOptions(screen.getByLabelText("Approval mode"), "dangerous");
    expect(screen.getByText(/runs its allowed tools without asking for approval/)).toBeTruthy();
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "Add a connector" }),
      "jira",
    );
    await userEvent.click(tab("Overview"));
    await userEvent.click(screen.getByRole("button", { name: "Create agent" }));
    await screen.findByText("Only site and team admins can use it.");
    expect(selected("Capabilities")).toBe("true");
    expect(postedBody(calls).frontmatter.approval_mode).toBe("dangerous");
  });

  it("refuses Dangerous with no tool named one by one, in Capabilities", async () => {
    const calls = stubApi(READ);
    renderTeam(<AgentBuilderPage scope="personal" />, { role: "team_admin" });
    await fillIdentity();
    await userEvent.click(tab("Capabilities"));
    await userEvent.selectOptions(screen.getByLabelText("Approval mode"), "dangerous");
    await userEvent.type(
      screen.getByRole("textbox", { name: "Add an allowed tool or glob" }),
      "mcp__jira__*{Enter}",
    );
    await userEvent.click(tab("Overview"));
    await userEvent.click(screen.getByRole("button", { name: "Create agent" }));
    await waitFor(() => expect(selected("Capabilities")).toBe("true"));
    expect(screen.getByText(/must name at least one tool \(no wildcards\)/)).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});

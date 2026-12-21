// @vitest-environment happy-dom
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { AGENT, READ, useAgentBuilderStubs } from "../../admin/agent-builder-pages.test-helpers";
import { AgentBuilderPage } from "../../admin/team/agent-builder/agent-builder-page";
import { AgentDraftEventsContext } from "../../admin/team/agent-builder/use-agent-draft";
import { answerConfirm, renderTeam, stubApi } from "../../admin/testing";
import { mayMakeTeamOwned, teamOwnedWarning } from "./make-team-owned";

/**
 * Make team-owned (KOBE-1045, Agent builder 5.12, AB-10) in the shared editor's Overview: offered
 * to Contributors and Team admins for their own never-published personal draft, it asks first with
 * who will see the draft, then the same editor carries on with the team-owned agent.
 */
useAgentBuilderStubs();

const PERSONAL = { ...AGENT, scope: "personal", currentVersion: null } as const;
const TEAM_OWNED = { ...PERSONAL, scope: "team" } as const;
const WARNING = "Builders and admins in Finance will see this draft.";

const PERSONAL_READ = {
  ...READ,
  "GET /v1/agents/a-1": [200, { agent: PERSONAL }],
  "GET /v1/agents/a-1/draft/revisions": [
    200,
    { agent: PERSONAL, agentTurn: false, revisions: [], held: [] },
  ],
} as const;

const noEvents = () => ({
  readyState: 1,
  onopen: null,
  onerror: null,
  addEventListener: () => undefined,
  close: () => undefined,
});

function render(permissions?: readonly string[]) {
  return renderTeam(
    <AgentDraftEventsContext.Provider value={noEvents}>
      <AgentBuilderPage agentId="a-1" scope="personal" />
    </AgentDraftEventsContext.Provider>,
    permissions ? { role: "member", permissions } : {},
  );
}

const overview = () => screen.findByRole("tabpanel", { name: "Overview" });

describe("Make team-owned (AB-10)", () => {
  it("asks first with who will see the draft, then shows the draft as the team's", async () => {
    const calls = stubApi({
      ...PERSONAL_READ,
      "POST /v1/agents/a-1/make-team-owned": [200, { agent: TEAM_OWNED }],
    });
    render();
    const panel = await overview();
    expect(within(panel).getByText("Personal")).toBeTruthy();
    const button = await within(panel).findByRole("button", { name: "Make team-owned…" });
    expect(button.getAttribute("aria-describedby")).toBeTruthy();
    expect(within(panel).getByText(WARNING)).toBeTruthy();

    // Cancel changes nothing.
    await userEvent.click(button);
    await answerConfirm("Make Triage team-owned?", "Cancel");
    expect(calls.some((c) => c.url.endsWith("/make-team-owned"))).toBe(false);

    await userEvent.click(button);
    const asked = await answerConfirm("Make Triage team-owned?", "Make team-owned");
    expect(asked).toContain(WARNING);
    expect(asked).toMatch(/can't be made personal again/);
    await waitFor(() =>
      expect(calls.filter((c) => c.url.endsWith("/make-team-owned"))).toHaveLength(1),
    );
    expect(await screen.findByText(`Team-owned. ${WARNING}`)).toBeTruthy();
    await waitFor(() => expect(within(panel).getByText("Team")).toBeTruthy());
    expect(within(panel).queryByRole("button", { name: "Make team-owned…" })).toBeNull();
  });

  it("shows the server's refusal and keeps the draft personal", async () => {
    stubApi({
      ...PERSONAL_READ,
      "POST /v1/agents/a-1/make-team-owned": [
        409,
        { code: "agent_turn", message: "The agent is changing this draft." },
      ],
    });
    render();
    const panel = await overview();
    await userEvent.click(await within(panel).findByRole("button", { name: "Make team-owned…" }));
    await answerConfirm("Make Triage team-owned?", "Make team-owned");
    expect(await screen.findByText(/The agent is changing this draft/)).toBeTruthy();
    expect(within(panel).getByText("Personal")).toBeTruthy();
  });

  it("waits for unsaved edits to be saved", async () => {
    stubApi(PERSONAL_READ);
    render();
    const panel = await overview();
    await userEvent.type(within(panel).getByRole("textbox", { name: "Role" }), "Sorts tickets");
    const button = within(panel).getByRole("button", { name: "Make team-owned…" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(within(panel).getByText(`Save your changes first. ${WARNING}`)).toBeTruthy();
  });

  it("is not offered to a member who can't build team agents, nor once published", async () => {
    stubApi(PERSONAL_READ);
    render(["team.agents.use", "team.personal.create"]);
    const panel = await overview();
    expect(within(panel).getByText("Personal")).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "Make team-owned…" })).toBeNull();

    const viewer = { userId: "u-me", permissions: ["team.agents.build"] };
    expect(mayMakeTeamOwned(PERSONAL, viewer)).toBe(true);
    expect(mayMakeTeamOwned({ ...PERSONAL, currentVersion: 1 }, viewer)).toBe(false);
    expect(mayMakeTeamOwned({ ...PERSONAL, archivedAt: "2026-12-01T00:00:00Z" }, viewer)).toBe(
      false,
    );
    expect(mayMakeTeamOwned(TEAM_OWNED, viewer)).toBe(false);
    expect(mayMakeTeamOwned({ ...PERSONAL, ownerUserId: "u-other" }, viewer)).toBe(false);
    expect(teamOwnedWarning("Ops")).toBe("Builders and admins in Ops will see this draft.");
  });

  it("has no axe violations with the button and its confirmation", async () => {
    stubApi(PERSONAL_READ);
    const { container } = render();
    const panel = await overview();
    const rules = {
      runOnly: { type: "tag" as const, values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    };
    await within(panel).findByRole("button", { name: "Make team-owned…" });
    expect((await axe.run(container, rules)).violations.map((v) => v.id)).toEqual([]);
    await userEvent.click(within(panel).getByRole("button", { name: "Make team-owned…" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Make Triage team-owned?" });
    expect((await axe.run(dialog, rules)).violations.map((v) => v.id)).toEqual([]);
  });
});

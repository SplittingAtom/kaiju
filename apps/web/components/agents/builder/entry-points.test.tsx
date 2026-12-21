// @vitest-environment happy-dom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT_WITH_CHAT_EVENT } from "../../../lib/agents/agent-tabs";
import { expectNoAxeViolations } from "../../../lib/testing/axe";
import { AGENT, READ, useAgentBuilderStubs } from "../../admin/agent-builder-pages.test-helpers";
import { forbidNativeConfirm, renderTeam, stubApi } from "../../admin/testing";
import { AgentBuilderPage } from "../../admin/team/agent-builder/agent-builder-page";
import { PanelCloseContext } from "../../shell/panel-close";
import { page, row } from "../roster-fixtures";
import { BUILDER, Page, ROSTER, rowAction, rowActions } from "../roster-testing";

/**
 * KOBE-1035 (spec 5.4, AB-1, AB-5): Build with chat on the Agents page and Edit beside chat on an
 * agent's row menu and in its full editor ask the workspace for a new conversation (with the
 * agent's builder tab beside it) and close the panel; outside the panel over the chat they are
 * not offered.
 */
useAgentBuilderStubs();
beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function listen() {
  const heard: unknown[] = [];
  const on = (e: Event) => heard.push((e as CustomEvent).detail);
  window.addEventListener(AGENT_WITH_CHAT_EVENT, on);
  return { heard, stop: () => window.removeEventListener(AGENT_WITH_CHAT_EVENT, on) };
}

const inPanel = (close: () => void, ui: React.ReactElement) => (
  <PanelCloseContext.Provider value={close}>{ui}</PanelCloseContext.Provider>
);

const NOTES = row({ agentId: "a-1", name: "Notes", actions: { edit: true } });

describe("the Agents page", () => {
  it("Build with chat starts a conversation for agent-creator and closes the panel", async () => {
    stubApi({ [ROSTER("personal")]: [200, page("personal", [NOTES])] });
    const close = vi.fn();
    const { heard, stop } = listen();
    const { container } = renderTeam(inPanel(close, <Page />), BUILDER);
    await userEvent.click(await screen.findByRole("button", { name: "Build with chat" }));
    expect(heard).toEqual([{}]);
    expect(close).toHaveBeenCalled();
    await expectNoAxeViolations(container);
    stop();
  });

  it("Edit beside chat on a row the member may edit", async () => {
    stubApi({
      [ROSTER("personal")]: [
        200,
        page("personal", [NOTES, row({ agentId: "a-2", name: "Lent", actions: {} })]),
      ],
    });
    const close = vi.fn();
    const { heard, stop } = listen();
    renderTeam(inPanel(close, <Page />), BUILDER);
    expect(await rowActions("Lent")).not.toContain("Edit beside chat");
    await rowAction("Notes", "Edit beside chat");
    expect(heard).toEqual([{ agentId: "a-1", name: "Notes" }]);
    expect(close).toHaveBeenCalled();
    stop();
  });

  it("offers neither outside the panel over the chat", async () => {
    stubApi({ [ROSTER("personal")]: [200, page("personal", [NOTES])] });
    renderTeam(<Page />, BUILDER);
    expect(await rowActions("Notes")).not.toContain("Edit beside chat");
    expect(screen.queryByRole("button", { name: "Build with chat" })).toBeNull();
  });
});

describe("the full editor", () => {
  it("Edit beside chat opens the same draft beside a new conversation", async () => {
    stubApi(READ);
    const close = vi.fn();
    const { heard, stop } = listen();
    renderTeam(inPanel(close, <AgentBuilderPage agentId="a-1" />));
    await userEvent.click(await screen.findByRole("button", { name: "Edit beside chat" }));
    expect(heard).toEqual([{ agentId: "a-1", name: AGENT.name }]);
    await waitFor(() => expect(close).toHaveBeenCalled());
    stop();
  });

  it("is not offered for an agent the member can't edit", async () => {
    stubApi({ ...READ, "GET /v1/agents/a-1": [200, { agent: { ...AGENT, canEdit: false } }] });
    renderTeam(inPanel(vi.fn(), <AgentBuilderPage agentId="a-1" />));
    await screen.findByRole("tabpanel", { name: "Overview" });
    expect(screen.queryByRole("button", { name: "Edit beside chat" })).toBeNull();
  });
});

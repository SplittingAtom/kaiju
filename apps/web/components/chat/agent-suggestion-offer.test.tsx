// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSuggestionApi } from "../../lib/agents/suggestion-api";
import { IN_THREAD_AGENT_PROMPT } from "../../lib/agents/from-conversation";
import {
  AgentSuggestionOffer,
  SUGGESTIONS_OFF_TEXT,
  resetAgentSuggestionChecks,
} from "./agent-suggestion-offer";

/**
 * KOBE-1036 (Agent builder 5.13, AB-17): the one-line agent suggestion under the reply. Asked once
 * per completed turn; Build it puts the `/agent` request with the member's own notes in the
 * composer (nothing sent); Not now and Don't suggest again answer the server and close it.
 */
const TEAM = "00000000-0000-4000-8000-0000000000t1";
const RUN = "00000000-0000-4000-8000-000000000001";
const OFFER = {
  text: "You set up jira the same way often. Build an agent for it?",
  topic: "jira",
  topicKind: "connector" as const,
  itemIds: ["00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000a2"],
};

function fakeApi(offer: typeof OFFER | null = OFFER) {
  const api = {
    check: vi.fn(() => Promise.resolve({ ok: true as const, status: 200, data: { offer } })),
    answer: vi.fn((answer: string) =>
      Promise.resolve({
        ok: true as const,
        status: 200,
        data: {
          notes: answer === "build" ? ["Pull jira issues as a table", "Filter to my bugs"] : [],
        },
      }),
    ),
    setting: vi.fn(),
    setSetting: vi.fn(),
  };
  return api as typeof api & AgentSuggestionApi;
}

async function axeClean() {
  const found = await axe.run(document.body, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    rules: { "color-contrast": { enabled: false } },
  });
  expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

beforeEach(() => resetAgentSuggestionChecks());
afterEach(cleanup);

describe("AgentSuggestionOffer", () => {
  it("asks nothing before a turn completed, and once per completed run", async () => {
    const api = fakeApi();
    const onBuild = vi.fn();
    const { rerender } = render(
      <AgentSuggestionOffer teamId={TEAM} runId={undefined} onBuild={onBuild} api={api} />,
    );
    expect(api.check).not.toHaveBeenCalled();
    rerender(<AgentSuggestionOffer teamId={TEAM} runId={RUN} onBuild={onBuild} api={api} />);
    await screen.findByText(OFFER.text);
    cleanup();
    render(<AgentSuggestionOffer teamId={TEAM} runId={RUN} onBuild={onBuild} api={api} />);
    expect(api.check).toHaveBeenCalledTimes(1);
    expect(api.check).toHaveBeenCalledWith(RUN);
  });

  it("shows nothing when the server offers nothing", async () => {
    const api = fakeApi(null);
    render(<AgentSuggestionOffer teamId={TEAM} runId={RUN} onBuild={vi.fn()} api={api} />);
    await waitFor(() => expect(api.check).toHaveBeenCalled());
    expect(screen.queryByRole("group", { name: "Agent suggestion" })).toBeNull();
  });

  it("shows the one-line offer with its three buttons, axe clean", async () => {
    render(<AgentSuggestionOffer teamId={TEAM} runId={RUN} onBuild={vi.fn()} api={fakeApi()} />);
    const group = await screen.findByRole("group", { name: "Agent suggestion" });
    expect(group.textContent).toContain(OFFER.text);
    for (const name of ["Build it", "Not now", "Don't suggest again"])
      expect(screen.getByRole("button", { name })).toBeTruthy();
    await axeClean();
  });

  it("Build it puts the /agent request with the member's own notes in the composer", async () => {
    const api = fakeApi();
    const onBuild = vi.fn();
    render(<AgentSuggestionOffer teamId={TEAM} runId={RUN} onBuild={onBuild} api={api} />);
    await userEvent.click(await screen.findByRole("button", { name: "Build it" }));
    expect(api.answer).toHaveBeenCalledWith("build", OFFER.itemIds);
    const text = String(onBuild.mock.calls[0]?.[0]);
    expect(text.startsWith(IN_THREAD_AGENT_PROMPT)).toBe(true);
    expect(text).toContain("It is for how I set up jira. My own notes about it:");
    expect(text).toContain("- Pull jira issues as a table\n- Filter to my bugs");
    expect(screen.queryByRole("group", { name: "Agent suggestion" })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("review it and send it");
  });

  it("Not now closes it without sending any memory ids", async () => {
    const api = fakeApi();
    const onBuild = vi.fn();
    render(<AgentSuggestionOffer teamId={TEAM} runId={RUN} onBuild={onBuild} api={api} />);
    await userEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(api.answer).toHaveBeenCalledWith("not_now", []);
    expect(onBuild).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Agent suggestion" })).toBeNull();
  });

  it("Don't suggest again says where to turn suggestions back on", async () => {
    const api = fakeApi();
    render(<AgentSuggestionOffer teamId={TEAM} runId={RUN} onBuild={vi.fn()} api={api} />);
    await userEvent.click(await screen.findByRole("button", { name: "Don't suggest again" }));
    expect(api.answer).toHaveBeenCalledWith("never", []);
    expect((await screen.findByRole("status")).textContent).toBe(SUGGESTIONS_OFF_TEXT);
    await axeClean();
  });
});

// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KaijuEventPayload } from "@kaiju/protocol";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { PREFERENCES_PATH } from "../../lib/shell/preferences";
import { isMacPlatform } from "../../lib/shell/shortcuts";
import { must } from "../../lib/testing/must";
import { composer, openApp, streaming } from "../chat/testing";

/**
 * KOBE-913: the artifact column collapses to a strip on its left edge and the conversation to a
 * strip on the right edge (Mod+Shift+, and Mod+Shift+., the palette, their buttons), stored per
 * member and window band; the collapsed conversation's strip shows the run's state. happy-dom has
 * no cascade: this pins the grid's and the strip's attributes; app/edge-glow.test.ts pins the CSS.
 */
let fake: FakeKaiju;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The band happy-dom's window is in (1024 px wide by default: medium). */
const band = () => (window.innerWidth >= 1100 ? "wide" : "medium");
const grid = () =>
  must(document.querySelector<HTMLElement>('[data-shell-region="artifact"]')?.parentElement);
const conversationCollapsed = () => grid().hasAttribute("data-conversation-collapsed");
const artifactCollapsed = () => grid().hasAttribute("data-artifact-collapsed");
const puts = () => fake.requests.filter((r) => r.method === "PUT" && r.path === PREFERENCES_PATH);
const strip = () => document.querySelector<HTMLElement>("[data-conversation-strip] button");
const main = () => must(document.getElementById("kaiju-chat-main"));

/** Mod+Shift with a punctuation key, as a US layout sends it (Shift+, types <). */
function pressModShiftPunct(key: "<" | ">") {
  fireEvent.keyDown(document.body, {
    key,
    code: key === "<" ? "Comma" : "Period",
    shiftKey: true,
    ...(isMacPlatform() ? { metaKey: true } : { ctrlKey: true }),
  });
}

async function openArtifact() {
  const t = fake.addThread("Reports");
  const u = fake.addEntry(t, null, { role: "user", content: "make it" });
  fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
  fake.addArtifact(t, { kind: "markdown", title: "Plan", versions: ["Plan body"] });
  openApp(fake, t);
  const list = await screen.findByRole("navigation", {
    name: "Artifacts and files in this conversation",
  });
  await userEvent.setup().click(within(list).getByRole("button", { name: "Open artifact Plan" }));
  await screen.findByRole("tab", { name: "Plan", selected: true });
  return t;
}

describe("collapsing the conversation (ac-1, ac-2)", { timeout: 20_000 }, () => {
  it("has its collapse button at the left of the conversation's header (KOBE-921)", async () => {
    await openArtifact();
    const button = screen.getByRole("button", { name: "Collapse the conversation" });
    const header = must(button.closest("header"));
    expect(header.firstElementChild).toBe(button);
  });

  it("folds to a strip on the right, the artifact column takes the width; expands; saved", async () => {
    await openArtifact();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Collapse the conversation" }));
    expect(conversationCollapsed()).toBe(true);
    expect(main().hidden).toBe(true);
    const button = must(strip());
    expect(button.getAttribute("aria-label")).toBe("Conversation collapsed");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    // The artifact column stays a column, with its tabs and no strip of its own.
    expect(artifactCollapsed()).toBe(false);
    expect(screen.getByRole("tab", { name: "Plan" })).toBeTruthy();
    await waitFor(() => expect(puts()).toHaveLength(1), { timeout: 3000 });
    expect(puts()[0]?.body).toEqual({
      collapsed_columns: { [band()]: { artifact: false, conversation: true } },
    });
    await user.click(button);
    expect(conversationCollapsed()).toBe(false);
    expect(main().hidden).toBe(false);
    expect(strip()).toBeNull();
    await waitFor(() => expect(puts()).toHaveLength(2), { timeout: 3000 });
  });

  it("applies the member's stored choice for this band only", async () => {
    fake.preferences = { collapsed_columns: { [band()]: { conversation: true } } };
    await openArtifact();
    await waitFor(() => expect(conversationCollapsed()).toBe(true));
    cleanup();
    const other = band() === "wide" ? "medium" : "wide";
    fake.preferences = { collapsed_columns: { [other]: { conversation: true } } };
    await openArtifact();
    await new Promise((r) => setTimeout(r, 300));
    expect(conversationCollapsed()).toBe(false);
  });

  it("can't collapse with nothing in the artifact column: it would leave nothing to read", async () => {
    fake.preferences = {
      collapsed_columns: { wide: { conversation: true }, medium: { conversation: true } },
    };
    const t = fake.addThread("Plain");
    openApp(fake, t);
    await composer();
    expect(screen.queryByRole("button", { name: "Collapse the conversation" })).toBeNull();
    pressModShiftPunct(">");
    expect(conversationCollapsed()).toBe(false);
    expect(main().hidden).toBe(false);
  });

  it("closing the artifact column's last tab brings the conversation back", async () => {
    await openArtifact();
    pressModShiftPunct(">");
    expect(conversationCollapsed()).toBe(true);
    // Hide the column (Mod+Shift+A): nothing else would be on screen.
    fireEvent.keyDown(document.body, {
      key: "A",
      code: "KeyA",
      shiftKey: true,
      ...(isMacPlatform() ? { metaKey: true } : { ctrlKey: true }),
    });
    await waitFor(() => expect(conversationCollapsed()).toBe(false));
    expect(main().hidden).toBe(false);
  });
});

describe("collapsing the artifact column (ac-1)", { timeout: 20_000 }, () => {
  it("has its collapse button at the right end of its header row (KOBE-921)", async () => {
    await openArtifact();
    const button = screen.getByRole("button", { name: "Collapse the artifact column" });
    const row = must(button.parentElement);
    expect(row.lastElementChild).toBe(button);
    expect(row.contains(screen.getByRole("tab", { name: "Plan" }))).toBe(true);
  });

  it("folds to a strip on its left edge with its tabs as icons; a tab expands it", async () => {
    await openArtifact();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Collapse the artifact column" }));
    expect(artifactCollapsed()).toBe(true);
    const column = must(document.getElementById("kaiju-artifact-column"));
    const stripEl = must(column.querySelector<HTMLElement>("[data-artifact-strip]"));
    const expand = within(stripEl).getByRole("button", { name: "Expand the artifact column" });
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    const tab = within(stripEl).getByRole("button", { name: "Plan" });
    expect(tab.getAttribute("aria-current")).toBe("true");
    expect(screen.queryByRole("tab", { name: "Plan" })).toBeNull();
    await waitFor(() => expect(puts()).toHaveLength(1), { timeout: 3000 });
    expect(puts()[0]?.body).toEqual({
      collapsed_columns: { [band()]: { artifact: true, conversation: false } },
    });
    await user.click(tab);
    expect(artifactCollapsed()).toBe(false);
    expect(screen.getByRole("tab", { name: "Plan", selected: true })).toBeTruthy();
  });

  it("collapsing one expands the other: never both", async () => {
    await openArtifact();
    pressModShiftPunct("<");
    expect(artifactCollapsed()).toBe(true);
    pressModShiftPunct(">");
    expect(conversationCollapsed()).toBe(true);
    expect(artifactCollapsed()).toBe(false);
    pressModShiftPunct(">");
    expect(conversationCollapsed()).toBe(false);
    expect(artifactCollapsed()).toBe(false);
  });
});

describe("the drawer layout (ac-4)", { timeout: 20_000 }, () => {
  it("changes nothing under 768 px: no controls, the stored choice not applied", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) => ({ matches: query.includes("max-width"), media: query }) as MediaQueryList,
    );
    fake.preferences = {
      collapsed_columns: { wide: { conversation: true }, medium: { conversation: true } },
    };
    const t = fake.addThread("Phone");
    openApp(fake, t);
    await composer();
    await new Promise((r) => setTimeout(r, 300));
    expect(conversationCollapsed()).toBe(false);
    expect(screen.queryByRole("button", { name: "Collapse the conversation" })).toBeNull();
  });
});

function asked(): KaijuEventPayload<"approval.requested"> {
  return {
    approval_id: "00000000-0000-4000-8000-000900000913",
    tool_call_id: "tc1",
    tool: "bash",
    input: { command: "rm -rf build" },
    risk: "write",
    reasons: [{ code: "risk_write", stage: "risk_class", message: "Changes files." }],
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  };
}

/** A run going in a thread with an artifact open, the conversation collapsed. */
async function collapsedWhileRunning() {
  const t = await openArtifact();
  const user = userEvent.setup();
  await user.type(await composer(), "go{Enter}");
  await waitFor(() => expect(fake.activeRun(t)).toBeDefined());
  const runId = must(fake.activeRun(t)).run_id;
  await streaming(fake, runId);
  pressModShiftPunct(">");
  expect(conversationCollapsed()).toBe(true);
  return { t, runId, user };
}

/** The glow rings the whole strip, its context gauge included (KOBE-921). */
const stripBox = () => document.querySelector<HTMLElement>("[data-conversation-strip]");
const glow = () => stripBox()?.getAttribute("data-kaiju-strip-glow") ?? null;

describe("the collapsed conversation's state (ac-3)", { timeout: 20_000 }, () => {
  it("green while running, with its word and accessible name", async () => {
    await collapsedWhileRunning();
    await waitFor(() => expect(glow()).toBe("running"));
    const button = must(strip());
    expect(button.getAttribute("aria-label")).toBe("Conversation collapsed: the agent is working");
    expect(button.textContent).toContain("Running");
    // Announced as it changes: the strip's live region says the same.
    const live = must(document.querySelector("[data-conversation-strip] [role=status]"));
    expect(live.textContent).toBe("Conversation collapsed: the agent is working");
  });

  it("pulsing green while an approval waits for the member", async () => {
    const { runId } = await collapsedWhileRunning();
    fake.agent.toolCall(runId, "tc1", "bash", { command: "rm -rf build" }, "m1");
    fake.requestApproval(runId, asked());
    await waitFor(() => expect(glow()).toBe("waiting"));
    expect(strip()?.getAttribute("aria-label")).toBe(
      "Conversation collapsed: waiting for your approval",
    );
    expect(strip()?.textContent).toContain("Approval");
  });

  it("green waiting for an interrupted run's Retry or Continue", async () => {
    const { runId } = await collapsedWhileRunning();
    fake.agent.loseSandbox(runId);
    await waitFor(() => expect(glow()).toBe("waiting"));
    expect(strip()?.textContent).toContain("Interrupted");
  });

  it("red after a failure, flashing first; clicking expands onto the notice", async () => {
    const { runId, user } = await collapsedWhileRunning();
    fake.agent.fail(runId, "start_failed", "No sandbox.");
    await waitFor(() => expect(glow()).toBe("error"));
    expect(strip()?.getAttribute("aria-label")).toBe("Conversation collapsed: the run failed");
    expect(["on", "off", "steady"]).toContain(stripBox()?.getAttribute("data-flash"));
    await user.click(must(strip()));
    expect(conversationCollapsed()).toBe(false);
    expect(await screen.findByText(/The run failed: No sandbox./)).toBeTruthy();
  });
});

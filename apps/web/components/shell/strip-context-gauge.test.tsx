// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { isMacPlatform } from "../../lib/shell/shortcuts";
import { must } from "../../lib/testing/must";
import { composer, openApp, streaming } from "../chat/testing";

/**
 * KOBE-921: the collapsed conversation's strip shows the thread's context gauge at its bottom,
 * drawn vertically, beside (never inside) the strip's expand button. Same levels and tooltip as the
 * gauge under the composer; a click opens the Context pane and leaves the column collapsed.
 */
let fake: FakeKaiju;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  fake.teamModels.push(
    {
      alias: "kimi",
      label: "Kimi K2.7 Code",
      enabled: true,
      is_default: true,
      context_window: 200_000,
    },
    { alias: "blank", label: "Blank", enabled: true, is_default: false },
  );
  vi.stubGlobal("fetch", fake.fetch);
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const grid = () =>
  must(document.querySelector<HTMLElement>('[data-shell-region="artifact"]')?.parentElement);
const conversationCollapsed = () => grid().hasAttribute("data-conversation-collapsed");
const stripEl = () => must(document.querySelector<HTMLElement>("[data-conversation-strip]"));
const stripButton = () => must(stripEl().querySelector<HTMLElement>("button"));
const stripGauge = () =>
  within(stripEl()).findByRole("meter", { name: "Context used" }, { timeout: 4_000 });

const latestCall = (tokens: number) => ({
  run_id: "00000000-0000-4000-8000-0000000000aa",
  at: "2026-10-14T10:00:00.000Z",
  model: "ollama/kimi",
  input_tokens: tokens - 3_000,
  cache_read_tokens: 1_000,
  cache_write_tokens: 2_000,
});

/** Mod+Shift+. as a US layout sends it (Shift+. types >). */
function collapseConversation() {
  fireEvent.keyDown(document.body, {
    key: ">",
    code: "Period",
    shiftKey: true,
    ...(isMacPlatform() ? { metaKey: true } : { ctrlKey: true }),
  });
}

/** A thread with an artifact open and `tokens` in its newest call, the conversation collapsed. */
async function collapsedWith(tokens: number, model: string | null = null) {
  const t = fake.addThread("Reports");
  must(fake.threads.get(t)).model = model;
  fake.threadLatestCall.set(t, latestCall(tokens));
  const u = fake.addEntry(t, null, { role: "user", content: "make it" });
  fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
  fake.addArtifact(t, { kind: "markdown", title: "Plan", versions: ["Plan body"] });
  openApp(fake, t);
  const user = userEvent.setup();
  const list = await screen.findByRole("navigation", {
    name: "Artifacts and files in this conversation",
  });
  await user.click(within(list).getByRole("button", { name: "Open artifact Plan" }));
  await screen.findByRole("tab", { name: "Plan", selected: true });
  // The header gauge has read run_usage before the column folds.
  await waitFor(() => must(document.querySelector("[data-context-gauge]")), { timeout: 4_000 });
  collapseConversation();
  expect(conversationCollapsed()).toBe(true);
  return { t, user };
}

describe("the collapsed conversation's context gauge (921 ac-2, ac-3)", { timeout: 20_000 }, () => {
  it("sits at the strip's bottom, vertical, beside the button, never inside it", async () => {
    await collapsedWith(142_000);
    const gauge = await stripGauge();
    expect(gauge.getAttribute("data-orientation")).toBe("vertical");
    expect(gauge.getAttribute("aria-valuetext")).toBe("142k of 200k tokens (71%) · Kimi K2.7 Code");
    expect(gauge.getAttribute("aria-valuenow")).toBe("142000");
    expect(gauge.getAttribute("data-level")).toBe("warn");
    // Fills bottom to top: the fill's height is the share used.
    expect(must(gauge.querySelector<HTMLElement>("span")).style.height).toBe("71%");
    // A sibling after the button: nothing interactive nested in the button.
    const button = stripButton();
    expect(button.contains(gauge)).toBe(false);
    expect(button.compareDocumentPosition(gauge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button.querySelector("button, a, input, [tabindex], [role=meter]")).toBeNull();
    // The only gauge on screen is the strip's: compact-now's lookup finds it first.
    expect(document.querySelector("[data-context-gauge]")).toBe(gauge);
  });

  it.each([
    [129_000, "ok"],
    [170_000, "full"],
  ])("at %i tokens is %s, like the header gauge", async (tokens, level) => {
    await collapsedWith(tokens);
    expect((await stripGauge()).getAttribute("data-level")).toBe(level);
  });

  it("updates live during a run", async () => {
    const { t, user } = await collapsedWith(42_000);
    const gauge = await stripGauge();
    // Expand to send, then fold again while the run goes.
    await user.click(stripButton());
    await user.type(await composer(), "Go on{Enter}");
    const run = await waitFor(() => must(fake.activeRun(t)));
    await streaming(fake, run.run_id);
    collapseConversation();
    fake.agent.commitPrompt(run.run_id);
    fake.agent.commit(run.run_id, {
      role: "assistant",
      content: [{ type: "text", text: "Reading the files." }],
      usage: { input: 1_000, output: 50, cacheRead: 99_000, cacheWrite: 0 },
    });
    await waitFor(async () =>
      expect((await stripGauge()).getAttribute("aria-valuenow")).toBe("100000"),
    );
    expect(gauge.isConnected).toBe(false);
  });

  it("shows the usage tooltip on hover; a click opens the Context pane and stays collapsed", async () => {
    const { user } = await collapsedWith(142_000);
    const gauge = await stripGauge();
    await user.hover(gauge);
    const tip = await waitFor(() =>
      must(document.querySelector<HTMLElement>('[data-slot="tooltip-content"]')),
    );
    expect(tip.textContent).toContain("142k of 200k tokens (71%) · Kimi K2.7 Code");
    expect(tip.textContent).toContain("Click to see the context");
    await user.click(gauge);
    await screen.findByRole("dialog", { name: "Context" });
    expect(conversationCollapsed()).toBe(true);
  });

  it("opens the Context pane from the keyboard too", async () => {
    const { user } = await collapsedWith(142_000);
    const gauge = await stripGauge();
    gauge.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog", { name: "Context" });
    expect(conversationCollapsed()).toBe(true);
  });

  it("without a context window shows the token count, compact", async () => {
    await collapsedWith(142_000, "blank");
    const face = await waitFor(() =>
      must(stripEl().querySelector<HTMLElement>("[data-context-gauge]")),
    );
    expect(face.textContent).toBe("Context used: 142k tokens");
    expect(face.getAttribute("data-orientation")).toBe("vertical");
    expect(stripButton().contains(face)).toBe(false);
  });
});

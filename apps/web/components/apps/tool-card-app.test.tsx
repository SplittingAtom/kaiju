// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableIframePageLoading":true,"handleDisabledFileLoadingAsSuccess":true},"width":1280,"height":800}
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import userEvent from "@testing-library/user-event";
import { composer, openApp, streaming } from "../chat/testing";

/**
 * KOBE-438 (MA-9) ac-2, ac-3, ac-5: an MCP tool card renders its app from the stored result (a
 * reload reads Postgres, never the upstream), the text card says why when the viewer gets text,
 * at most 3 frames are live per thread ("Show app" retires the least recent), and Expand moves
 * the app into the artifact column, where the tool call is then one line that brings its tab
 * forward (KOBE-976).
 */
let fake: FakeKaiju;
/** The options each IntersectionObserver was made with (KOBE-445). */
let observed: (IntersectionObserverInit | undefined)[];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  observed = [];
  vi.stubGlobal("fetch", fake.fetch);
  // happy-dom never lays out: every card is in view.
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        private readonly cb: IntersectionObserverCallback,
        options?: IntersectionObserverInit,
      ) {
        observed.push(options);
      }
      observe(target: Element) {
        this.cb([{ isIntersecting: true, target } as IntersectionObserverEntry], this as never);
      }
      disconnect() {}
      unobserve() {}
    },
  );
});

const SHA = "e".repeat(64);
const APP_ID = "a".repeat(64);
const TOOL = "mcp__catalyst__open_explorer";

function thread(calls: readonly string[]) {
  const t = fake.addThread("Explorer");
  let parent = fake.addEntry(t, null, { role: "user", content: "Open the explorer" });
  const prompt = parent;
  for (const id of calls) {
    const a = fake.addEntry(t, parent, {
      role: "assistant",
      content: [{ type: "toolCall", id, name: TOOL, arguments: { q: id } }],
    });
    parent = fake.addEntry(t, a, {
      role: "toolResult",
      toolCallId: id,
      toolName: TOOL,
      content: [{ type: "text", text: `text of ${id}` }],
      isError: false,
    });
  }
  fake.addEntry(t, parent, { role: "assistant", content: [{ type: "text", text: "Here." }] });
  return { t, prompt };
}

function view(prompt: string, id: string, extra: Record<string, unknown> = {}) {
  return {
    result_ref: `ref-${id}`,
    run_id: "run-1",
    user_entry_id: prompt,
    tool_call_id: id,
    entry_id: null,
    connector_id: "c1",
    connector_name: "Catalyst",
    tool: "open_explorer",
    app_id: APP_ID,
    template_sha256: SHA,
    view: "app",
    app: { title: "Lakehouse Explorer" },
    ...extra,
  };
}

const frames = () =>
  screen.queryAllByTitle("Lakehouse Explorer (app from Catalyst)") as HTMLIFrameElement[];

const SIDE = /open in the side column/i;
/** The tool call of a card (its `<section>`). */
const callOf = (card: HTMLElement) => must(card.closest("section"));
/** The tool call's one line while its app is open in the side column (KOBE-976). */
const sideLine = (card: HTMLElement) =>
  within(callOf(card)).findByRole("button", { name: SIDE }, { timeout: 4_000 });
/** One line: no placeholder, no Expand row, nothing under the header. */
function expectOneLine(card: HTMLElement) {
  const call = callOf(card);
  expect(within(call).queryByText("Opened in the side column")).toBeNull();
  expect(call.querySelector("[data-kaiju-app-placeholder]")).toBeNull();
  expect(within(call).queryByRole("button", { name: "Expand" })).toBeNull();
  expect(card.textContent).toBe("");
  expect(card.className).not.toMatch(/border-t/);
}

describe("apps in tool cards (KOBE-438)", () => {
  it("renders the app from the stored result, and text with its reason otherwise", async () => {
    const { t, prompt } = thread(["tc1", "tc2", "tc3"]);
    fake.appResults.set(t, [
      view(prompt, "tc1"),
      view(prompt, "tc2", { view: "text", reason: "no_access", app: undefined }),
      view(prompt, "tc3", { view: "text", reason: "template_changed", app: undefined }),
    ]);
    fake.appResultBodies.set("ref-tc1", { structuredContent: { namespaces: ["a"] } });
    openApp(fake, t);
    await waitFor(() => expect(frames()).toHaveLength(1), { timeout: 4_000 });
    const frame = must(frames()[0]);
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toContain(`/v1/team/apps/${APP_ID}/frame?`);
    expect(frame.getAttribute("src")).toContain(`sha256=${SHA}`);
    // The answer has an app: its other tool cards are under Show response (KOBE-608).
    expect(screen.queryByText("Connect Catalyst to use this app.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show response" }));
    expect(screen.getByText("Connect Catalyst to use this app.")).toBeTruthy();
    expect(screen.getByText("This app changed and is waiting for review.")).toBeTruthy();
    // The reload read the stored result; nothing else (no call, no upstream).
    const paths = fake.requests.map((r) => r.path.split("?")[0] ?? "");
    expect(paths).toContain(`/v1/threads/${t}/app-results/ref-tc1`);
    expect(paths.some((p) => p.endsWith("/calls"))).toBe(false);
    expect(paths).not.toContain(`/v1/threads/${t}/app-results/ref-tc2`);
  });

  it("keeps at most 3 frames live; Show app retires the least recent", async () => {
    const ids = ["tc1", "tc2", "tc3", "tc4"];
    const { t, prompt } = thread(ids);
    fake.appResults.set(
      t,
      ids.map((id) => view(prompt, id)),
    );
    for (const id of ids) fake.appResultBodies.set(`ref-${id}`, { id });
    openApp(fake, t);
    await waitFor(() => expect(frames()).toHaveLength(3), { timeout: 4_000 });
    const show = await screen.findByRole("button", { name: "Show app" });
    fireEvent.click(show);
    // One frame is torn down (after ui/resource-teardown times out) and the fourth comes up.
    await waitFor(
      () => {
        expect(frames()).toHaveLength(3);
        expect(document.querySelector('[data-kaiju-app-card="ref-tc4"] iframe')).not.toBeNull();
      },
      { timeout: 4_000 },
    );
  });

  it("counts an expanded app toward the 3 live frames (review LOW-4)", async () => {
    const ids = ["tc1", "tc2", "tc3", "tc4"];
    const { t, prompt } = thread(ids);
    fake.appResults.set(
      t,
      ids.map((id) => view(prompt, id)),
    );
    for (const id of ids) fake.appResultBodies.set(`ref-${id}`, { id });
    openApp(fake, t);
    await waitFor(() => expect(frames()).toHaveLength(3), { timeout: 4_000 });
    const first = must(document.querySelector('[data-kaiju-app-card="ref-tc1"]')) as HTMLElement;
    fireEvent.click(within(first).getByRole("button", { name: "Expand" }));
    await sideLine(first);
    expectOneLine(first);
    // Two inline frames and the column's: still three, and the fourth card still waits.
    await waitFor(() => expect(frames()).toHaveLength(3), { timeout: 4_000 });
    expect(screen.getByRole("button", { name: "Show app" })).toBeTruthy();
  });

  it("expands into the artifact column; the tool call is then one line (KOBE-976)", async () => {
    const { t, prompt } = thread(["tc1"]);
    fake.appResults.set(t, [view(prompt, "tc1")]);
    fake.appResultBodies.set("ref-tc1", { id: "tc1" });
    openApp(fake, t);
    await waitFor(() => expect(frames()).toHaveLength(1), { timeout: 4_000 });
    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    const card = must(document.querySelector('[data-kaiju-app-card="ref-tc1"]')) as HTMLElement;
    const line = await sideLine(card);
    expectOneLine(card);
    // The line is the tool call's header: its name and status, then the open-in-side cue.
    expect(line.textContent).toContain(TOOL);
    expect(line.querySelector("[data-kaiju-app-side-icon]")).not.toBeNull();
    // On the same line: the line and its Details toggle, nothing else; no tooltip repeating it.
    const details = within(callOf(card)).getByRole("button", { name: "Details" });
    expect(within(callOf(card)).queryAllByRole("button")).toEqual([details, line]);
    expect(line.hasAttribute("title")).toBe(false);
    await waitFor(() => expect(within(card).queryByTitle(/app from Catalyst/)).toBeNull(), {
      timeout: 4_000,
    });
    // One live frame: the column's.
    await waitFor(() => expect(frames()).toHaveLength(1), { timeout: 4_000 });
    expect(must(frames()[0]).closest("[role=tabpanel]")).not.toBeNull();
  });

  it("Expand hands the focus to the line that replaces it (KOBE-976 review)", async () => {
    const { t, prompt } = thread(["tc1"]);
    fake.appResults.set(t, [view(prompt, "tc1")]);
    fake.appResultBodies.set("ref-tc1", { id: "tc1" });
    openApp(fake, t);
    await waitFor(() => expect(frames()).toHaveLength(1), { timeout: 4_000 });
    await userEvent.setup().click(screen.getByRole("button", { name: "Expand" }));
    const card = must(document.querySelector('[data-kaiju-app-card="ref-tc1"]')) as HTMLElement;
    const line = await sideLine(card);
    await waitFor(() => expect(document.activeElement).toBe(line));
  });

  it("Details on the line shows the tool's input and output, and hides them again (KOBE-976 review)", async () => {
    const { t, prompt } = thread(["tc1"]);
    fake.appResults.set(t, [view(prompt, "tc1")]);
    fake.appResultBodies.set("ref-tc1", { id: "tc1" });
    openApp(fake, t);
    await waitFor(() => expect(frames()).toHaveLength(1), { timeout: 4_000 });
    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    const card = must(document.querySelector('[data-kaiju-app-card="ref-tc1"]')) as HTMLElement;
    await sideLine(card);
    const call = callOf(card);
    const details = within(call).getByRole("button", { name: "Details" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    const body = must(document.getElementById(must(details.getAttribute("aria-controls"))));
    expect(body.hidden).toBe(true);
    fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    expect(body.hidden).toBe(false);
    expect(within(body).getByLabelText("Input").textContent).toContain("tc1");
    // Still the one line above it: the side line stays.
    await sideLine(card);
    fireEvent.click(details);
    expect(body.hidden).toBe(true);
  });

  it("opens a tool card's app in the artifact column when a site admin placed it there (KOBE-531)", async () => {
    const { t, prompt } = thread(["tc1"]);
    fake.appResults.set(t, [
      view(prompt, "tc1", { app: { title: "Lakehouse Explorer", placement: "artifacts" } }),
    ]);
    fake.appResultBodies.set("ref-tc1", { id: "tc1" });
    openApp(fake, t);
    const card = await waitFor(
      () => must(document.querySelector('[data-kaiju-app-card="ref-tc1"]')) as HTMLElement,
      { timeout: 4_000 },
    );
    await sideLine(card);
    expectOneLine(card);
    await waitFor(() => expect(frames()).toHaveLength(1), { timeout: 4_000 });
    expect(must(frames()[0]).closest("[role=tabpanel]")).not.toBeNull();
    expect(screen.getByRole("tab", { name: "Lakehouse Explorer", selected: true })).toBeTruthy();
  });

  it("a click on the line brings the app's tab forward (KOBE-976)", async () => {
    const { t, prompt } = thread(["tc1", "tc2"]);
    fake.appResults.set(t, [view(prompt, "tc1"), view(prompt, "tc2")]);
    fake.appResultBodies.set("ref-tc1", { id: "tc1" });
    fake.appResultBodies.set("ref-tc2", { id: "tc2" });
    openApp(fake, t);
    await waitFor(() => expect(frames()).toHaveLength(2), { timeout: 4_000 });
    const card = (id: string) =>
      must(document.querySelector(`[data-kaiju-app-card="ref-${id}"]`)) as HTMLElement;
    fireEvent.click(within(card("tc1")).getByRole("button", { name: "Expand" }));
    const first = await sideLine(card("tc1"));
    fireEvent.click(within(card("tc2")).getByRole("button", { name: "Expand" }));
    await sideLine(card("tc2"));
    const selected = () =>
      screen
        .getAllByRole("tab", { name: "Lakehouse Explorer" })
        .map((tab) => tab.getAttribute("aria-selected") === "true");
    await waitFor(() => expect(selected()).toEqual([false, true]));
    fireEvent.click(first);
    await waitFor(() => expect(selected()).toEqual([true, false]));
    // Still two tabs and one line each: nothing reopened inline.
    expectOneLine(card("tc1"));
    expectOneLine(card("tc2"));
  });

  it("closing the tab gives the card its app back, Expand and all (KOBE-976)", async () => {
    const { t, prompt } = thread(["tc1"]);
    fake.appResults.set(t, [view(prompt, "tc1")]);
    fake.appResultBodies.set("ref-tc1", { id: "tc1" });
    openApp(fake, t);
    await waitFor(() => expect(frames()).toHaveLength(1), { timeout: 4_000 });
    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    const card = must(document.querySelector('[data-kaiju-app-card="ref-tc1"]')) as HTMLElement;
    await sideLine(card);
    fireEvent.click(screen.getByRole("button", { name: "Close Lakehouse Explorer" }));
    await waitFor(() => expect(within(card).getByTitle(/app from Catalyst/)).toBeTruthy(), {
      timeout: 4_000,
    });
    expect(within(callOf(card)).queryByRole("button", { name: SIDE })).toBeNull();
    expect(within(card).getByRole("button", { name: "Expand" })).toBeTruthy();
    // The header is the disclosure again.
    const header = within(callOf(card)).getByRole("button", { name: new RegExp(TOOL) });
    expect(header.getAttribute("aria-expanded")).toBe("false");
  });

  it("renders the app in the live run's card once its tool result carries the marker", async () => {
    const t = fake.addThread("Live");
    openApp(fake, t);
    const user = userEvent.setup();
    await user.type(await composer(), "open the explorer{Enter}");
    await waitFor(() => expect(fake.activeRun(t)).toBeDefined());
    const run = must(fake.activeRun(t));
    await streaming(fake, run.run_id);
    fake.agent.toolCall(run.run_id, "tc1", TOOL, { q: "x" }, "m1");
    fake.appResults.set(t, [{ ...view("", "tc1"), user_entry_id: null, run_id: run.run_id }]);
    fake.appResultBodies.set("ref-tc1", { id: "tc1" });
    fake.emit(run.run_id, "tool.result", {
      tool_call_id: "tc1",
      tool: TOOL,
      is_error: false,
      preview: "text of tc1",
      truncated: false,
      app: {
        connector_id: "11111111-1111-4111-8111-111111111111",
        app_id: APP_ID,
        template_sha256: SHA,
        result_ref: "22222222-2222-4222-8222-222222222222",
      },
    });
    await waitFor(() => expect(frames()).toHaveLength(1), { timeout: 4_000 });
  });

  it("finds the card after a reload when system and custom entries precede the prompt (KOBE-445)", async () => {
    // The gate's shape: Pi's settings entries, its system message, the prompt, the app call, an
    // answer, Kaiju's branch entry, then a second prompt and its answer.
    const t = fake.addThread("Gate shape");
    const model = fake.addSystemEntry(t, null, "model_change", { modelId: "m", provider: "kaiju" });
    const level = fake.addSystemEntry(t, model, "thinking_level_change", { thinkingLevel: "off" });
    const system = fake.addEntry(t, level, { role: "system", content: "", sections: {} });
    const prompt = fake.addEntry(t, system, {
      role: "user",
      content: [{ type: "text", text: "Open" }],
    });
    const call = fake.addEntry(t, prompt, {
      role: "assistant",
      content: [{ type: "toolCall", id: "tc1", name: TOOL, arguments: {} }],
    });
    const result = fake.addEntry(t, call, {
      role: "toolResult",
      toolCallId: "tc1",
      toolName: TOOL,
      content: [{ type: "text", text: "18 catalogs" }],
      isError: false,
    });
    const answer = fake.addEntry(t, result, {
      role: "assistant",
      content: [{ type: "text", text: "Opened." }],
    });
    const branch = fake.addSystemEntry(t, answer, "custom", {
      customType: "kaiju.branch",
      data: { run_id: "run-2" },
    });
    const second = fake.addEntry(t, branch, { role: "user", content: "Use the table" });
    fake.addEntry(t, second, { role: "assistant", content: [{ type: "text", text: "Done." }] });
    fake.appResults.set(t, [view(prompt, "tc1")]);
    fake.appResultBodies.set("ref-tc1", { id: "tc1" });
    openApp(fake, t);
    await waitFor(() => expect(frames()).toHaveLength(1), { timeout: 4_000 });
    const paths = fake.requests.map((r) => r.path.split("?")[0] ?? "");
    expect(paths).toContain(`/v1/threads/${t}/app-results/ref-tc1`);
    expect(paths.some((p) => p.endsWith("/calls"))).toBe(false);
  });

  it("falls back to the tool call id when the prompt entry does not place the result (KOBE-445)", async () => {
    const { t } = thread(["tc1"]);
    fake.appResults.set(t, [view("not-the-prompt", "tc1")]);
    fake.appResultBodies.set("ref-tc1", { id: "tc1" });
    openApp(fake, t);
    await waitFor(() => expect(frames()).toHaveLength(1), { timeout: 4_000 });
  });

  it("measures nearness against the conversation's scroller, not the window (KOBE-445)", async () => {
    // With the window as root, the margins never apply inside the scrolling conversation: a card
    // above the fold after a reload never came near and stayed on "Loading app".
    const { t, prompt } = thread(["tc1"]);
    fake.appResults.set(t, [view(prompt, "tc1")]);
    fake.appResultBodies.set("ref-tc1", { id: "tc1" });
    openApp(fake, t);
    await waitFor(() => expect(frames()).toHaveLength(1), { timeout: 4_000 });
    const scroller = document.querySelector('[data-kaiju-scroll="messages"]');
    expect(scroller).not.toBeNull();
    // The cards' observers: one viewport (near) and three (within).
    const cards = observed.filter(
      (o) => o?.rootMargin === "100% 0px" || o?.rootMargin === "300% 0px",
    );
    expect(cards.length).toBeGreaterThan(0);
    for (const o of cards) expect(o?.root).toBe(scroller);
  });
});

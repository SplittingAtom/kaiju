// @vitest-environment happy-dom
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SPLIT_FLAG_KEY } from "../../lib/chat/split-flag";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { MentionStore } from "../../lib/chat/mentions";
import { ThreadActivityStore } from "../../lib/chat/thread-activity";
import { isMacPlatform } from "../../lib/shell/shortcuts";
import { must } from "../../lib/testing/must";
import { chatRequests, openApp } from "./testing";
import { THREAD_NOT_FOUND_NOTICE } from "./thread-not-found-notice";

/**
 * Split conversations SC-A (KOBE-916): two panes, each a full conversation (ac-1); the shortcuts
 * and the palette act on the focused pane (ac-2); both threads count as on screen and
 * `?thread2` round-trips through a refresh and Back (ac-3). Behind a flag until SC-B.
 */
let fake: FakeKaiju;
const WAIT = { timeout: 10_000 };

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  localStorage.setItem(SPLIT_FLAG_KEY, "on");
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function pane(which: "primary" | "secondary"): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-kaiju-pane="${which}"]`);
  if (el === null) throw new Error(`no ${which} pane`);
  return el;
}

/** Waits for `text` in the pane (the app and the pane render after the session loads). */
async function findIn(which: "primary" | "secondary", text: string): Promise<HTMLElement> {
  return waitFor(() => within(pane(which)).getByText(text), WAIT);
}

/** The pane's message box once it is usable (a thread opened by its address waits, KOBE-866). */
async function paneComposer(which: "primary" | "secondary"): Promise<HTMLTextAreaElement> {
  return waitFor(() => {
    const input = within(pane(which)).getByLabelText("Message") as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);
    return input;
  }, WAIT);
}

function twoThreads() {
  const a = fake.addThread("Quarterly report");
  fake.addEntry(a, null, { role: "user", content: "hello from the report" });
  const b = fake.addThread("Quick question");
  fake.addEntry(b, null, { role: "user", content: "hello from the question" });
  return { a, b };
}

function openSplit(a: string, b: string) {
  return openApp(fake, undefined, undefined, `?thread=${a}&thread2=${b}`);
}

const MOD = () => (isMacPlatform() ? { metaKey: true } : { ctrlKey: true });

function hit(key: string, extra: Partial<KeyboardEventInit> = {}) {
  const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : undefined;
  fireEvent.keyDown(document.body, { key, code, ...MOD(), ...extra });
}

describe("two conversation panes (ac-1)", () => {
  it("each pane shows its own thread, and a message sent in one runs only there", async () => {
    const { a, b } = twoThreads();
    openSplit(a, b);
    expect(await findIn("primary", "hello from the report")).toBeTruthy();
    expect(await findIn("secondary", "hello from the question")).toBeTruthy();
    expect(within(pane("primary")).queryByText("hello from the question")).toBeNull();
    // Each pane has its own title, message box and element ids.
    expect(document.getElementById("kaiju-thread-title")?.textContent).toBe("Quarterly report");
    expect(document.getElementById("kaiju-thread-title-2")?.textContent).toBe("Quick question");
    const second = await paneComposer("secondary");
    expect(second.id).toBe("kaiju-composer-2");
    await userEvent.setup().type(second, "and another thing{Enter}");
    await waitFor(() => expect(fake.activeRun(b)).toBeDefined(), WAIT);
    expect(fake.activeRun(a)).toBeUndefined();
    expect(must(fake.activeRun(b)).input).toBe("and another thing");
  });

  it("without the flag ?thread2 is ignored: one pane, as before", async () => {
    localStorage.removeItem(SPLIT_FLAG_KEY);
    const { a, b } = twoThreads();
    openSplit(a, b);
    expect(await findIn("primary", "hello from the report")).toBeTruthy();
    expect(document.querySelector('[data-kaiju-pane="secondary"]')).toBeNull();
  });

  it("a second thread not found leaves a new conversation in that pane with the notice (KOBE-933)", async () => {
    const { a } = twoThreads();
    const missing = "00000000-0000-4000-8000-00009999aaaa";
    openSplit(a, missing);
    expect(await findIn("secondary", THREAD_NOT_FOUND_NOTICE)).toBeTruthy();
    expect(window.location.search).toBe(`?thread=${a}`);
    expect(await findIn("primary", "hello from the report")).toBeTruthy();
    expect(await paneComposer("secondary")).toBeTruthy();
  });
});

describe("the focused pane (ac-2)", () => {
  it("New conversation (Mod+Shift+O) replaces the focused pane only (SC-7)", async () => {
    const { a, b } = twoThreads();
    openSplit(a, b);
    await findIn("secondary", "hello from the question");
    await findIn("primary", "hello from the report");
    fireEvent.pointerDown(await paneComposer("secondary"));
    await waitFor(() =>
      expect(pane("secondary").hasAttribute("data-kaiju-pane-focused")).toBe(true),
    );
    hit("O", { shiftKey: true });
    await waitFor(
      () => expect(within(pane("secondary")).queryByText("hello from the question")).toBeNull(),
      WAIT,
    );
    expect(within(pane("primary")).getByText("hello from the report")).toBeTruthy();
    expect(window.location.search).toBe(`?thread=${a}`);
    fireEvent.pointerDown(await paneComposer("primary"));
    await waitFor(() => expect(pane("primary").hasAttribute("data-kaiju-pane-focused")).toBe(true));
    hit("O", { shiftKey: true });
    await waitFor(
      () => expect(within(pane("primary")).queryByText("hello from the report")).toBeNull(),
      WAIT,
    );
  });

  it("Stop (Mod+.) stops the focused pane's run, not the other's", async () => {
    const { a, b } = twoThreads();
    openSplit(a, b);
    const user = userEvent.setup();
    await user.type(await paneComposer("primary"), "first run{Enter}");
    await waitFor(() => expect(fake.activeRun(a)).toBeDefined(), WAIT);
    await user.type(await paneComposer("secondary"), "second run{Enter}");
    await waitFor(() => expect(fake.activeRun(b)).toBeDefined(), WAIT);
    const runA = must(fake.activeRun(a)).run_id;
    const runB = must(fake.activeRun(b)).run_id;
    await waitFor(() =>
      expect(fake.openStreams.map((s) => s.runId).sort()).toEqual([runA, runB].sort()),
    );
    const cancels = () =>
      chatRequests(fake, "POST")
        .filter((r) => r.path.endsWith("/cancel"))
        .map((r) => r.path);
    // The secondary pane was typed in last: it is the focused one.
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    hit(".");
    await waitFor(() => expect(cancels().length).toBe(1), WAIT);
    expect(cancels()[0]).toContain(runB);
    expect(cancels()[0]).not.toContain(runA);
  });
});

describe("review fixes", () => {
  it("a new conversation in each pane keeps its own draft: a send in one clears only its own", async () => {
    const { a, b } = twoThreads();
    openSplit(a, b);
    await findIn("secondary", "hello from the question");
    fireEvent.pointerDown(await paneComposer("secondary"));
    await waitFor(() =>
      expect(pane("secondary").hasAttribute("data-kaiju-pane-focused")).toBe(true),
    );
    hit("O", { shiftKey: true });
    await waitFor(
      () => expect(within(pane("secondary")).queryByText("hello from the question")).toBeNull(),
      WAIT,
    );
    const clear = vi.spyOn(MentionStore.prototype, "clear");
    await userEvent.setup().type(await paneComposer("secondary"), "a fresh start{Enter}");
    await waitFor(() => expect(fake.threads.size).toBe(3), WAIT);
    await waitFor(() => expect(clear).toHaveBeenCalledWith("new-2"));
    expect(clear).not.toHaveBeenCalledWith("new");
  });

  it("the first pane is focused again once the split closes", async () => {
    const { a, b } = twoThreads();
    openSplit(a, b);
    fireEvent.pointerDown(await paneComposer("secondary"));
    await waitFor(() =>
      expect(pane("secondary").hasAttribute("data-kaiju-pane-focused")).toBe(true),
    );
    act(() => {
      window.history.replaceState(null, "", `/?thread=${a}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() => expect(document.querySelector('[data-kaiju-pane="secondary"]')).toBeNull());
    act(() => {
      window.history.replaceState(null, "", `/?thread=${a}&thread2=${b}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await findIn("secondary", "hello from the question");
    expect(pane("primary").hasAttribute("data-kaiju-pane-focused")).toBe(true);
    expect(pane("secondary").hasAttribute("data-kaiju-pane-focused")).toBe(false);
  });
});

describe("on screen and the address (ac-3)", () => {
  it("both threads are on screen", async () => {
    const onScreen = vi.spyOn(ThreadActivityStore.prototype, "setOnScreen");
    const { a, b } = twoThreads();
    openSplit(a, b);
    await waitFor(() => expect(onScreen).toHaveBeenLastCalledWith([a, b]));
  });

  it("a refresh reopens the split; Back closes the second pane before it changes the first", async () => {
    const { a, b } = twoThreads();
    const c = fake.addThread("Older");
    fake.addEntry(c, null, { role: "user", content: "hello from older" });
    openSplit(a, b);
    await findIn("secondary", "hello from the question");
    expect(window.location.search).toBe(`?thread=${a}&thread2=${b}`);
    // Back to an entry that names another first thread and no second: only the second closes.
    act(() => {
      window.history.replaceState(null, "", `/?thread=${c}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() => expect(document.querySelector('[data-kaiju-pane="secondary"]')).toBeNull());
    expect(window.location.search).toBe(`?thread=${a}`);
    expect(within(pane("primary")).getByText("hello from the report")).toBeTruthy();
    // Forward again to the split: it reopens.
    act(() => {
      window.history.replaceState(null, "", `/?thread=${a}&thread2=${b}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(await findIn("secondary", "hello from the question")).toBeTruthy();
    // A step back that leaves the first thread as it is closes the second pane.
    act(() => {
      window.history.replaceState(null, "", `/?thread=${a}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() => expect(document.querySelector('[data-kaiju-pane="secondary"]')).toBeNull());
    cleanup();
    // Refresh: the address reopens both.
    openSplit(a, b);
    expect(await findIn("secondary", "hello from the question")).toBeTruthy();
    expect(await findIn("primary", "hello from the report")).toBeTruthy();
  });
});

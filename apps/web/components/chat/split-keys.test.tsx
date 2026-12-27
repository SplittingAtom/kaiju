// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { ThreadActivityStore } from "../../lib/chat/thread-activity";
import { isMacPlatform } from "../../lib/shell/shortcuts";
import { must } from "../../lib/testing/must";
import { openApp } from "./testing";
import { resetComposerFocusForTests } from "./use-composer-focus";

/**
 * Split conversations SC-D (KOBE-919): the split's keys and announcements naming the conversation
 * (ac-1); the Threads panel marks both threads on screen, the tab's title names both, and a
 * collapsed pane or column does not count as seen (ac-2, spec §4.4).
 */
let fake: FakeKaiju;
const WAIT = { timeout: 10_000 };

beforeEach(() => {
  resetComposerFocusForTests();
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
  Element.prototype.scrollIntoView = () => {};
  // happy-dom reports AltGraph whenever Alt is down; browsers only for the AltGr key.
  const real = KeyboardEvent.prototype.getModifierState;
  vi.spyOn(KeyboardEvent.prototype, "getModifierState").mockImplementation(function (
    this: KeyboardEvent,
    key: string,
  ) {
    return key === "AltGraph" ? false : real.call(this, key);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function windowWidth(px: number) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: query.includes("prefers-reduced-motion")
          ? false
          : Number(/width >= (\d+)px/.exec(query)?.[1] ?? Infinity) <= px,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

const pane = (which: "primary" | "secondary") =>
  must(document.querySelector<HTMLElement>(`[data-kaiju-pane="${which}"]`));
const focusedPane = () =>
  document.querySelector<HTMLElement>("[data-kaiju-pane-focused]")?.dataset.kaijuPane;
const split = () => must(document.querySelector<HTMLElement>("[data-kaiju-split]"));
const statusText = () =>
  // The refused shortcut's toast (KOBE-1115).
  document.querySelector('[data-testid="kaiju-shortcut"] [data-kaiju-toast] p')?.textContent ?? "";

function threads() {
  const a = fake.addThread("Quarterly report");
  const u = fake.addEntry(a, null, { role: "user", content: "hello from the report" });
  fake.addEntry(a, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
  fake.addArtifact(a, { kind: "markdown", title: "Plan", versions: ["Plan body"] });
  const b = fake.addThread("Quick question");
  fake.addEntry(b, null, { role: "user", content: "hello from the question" });
  const c = fake.addThread("Older notes");
  fake.addEntry(c, null, { role: "user", content: "hello from the notes" });
  return { a, b, c };
}

async function openSplit() {
  const ids = threads();
  openApp(fake, undefined, undefined, `?thread=${ids.a}&thread2=${ids.b}`);
  await waitFor(() => within(pane("secondary")).getByText("hello from the question"), WAIT);
  await waitFor(() => within(pane("primary")).getByText("hello from the report"), WAIT);
  return ids;
}

/** The Threads panel over the split (its address keeps both threads). */
async function openThreadsPanel(): Promise<HTMLElement> {
  act(() => {
    window.history.pushState(null, "", `/threads${window.location.search}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  return screen.findByRole("dialog", { name: "Threads" }, WAIT);
}

async function composer(which: "primary" | "secondary"): Promise<HTMLTextAreaElement> {
  return waitFor(() => {
    const input = within(pane(which)).getByLabelText("Message") as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);
    return input;
  }, WAIT);
}

const MOD = (): KeyboardEventInit => ({ metaKey: isMacPlatform(), ctrlKey: !isMacPlatform() });
const CODES: Readonly<Record<string, string>> = {
  "1": "Digit1",
  "2": "Digit2",
  ".": "Period",
  "\\": "Backslash",
  x: "KeyX",
};

/** Mod+Alt+`key`, typed where the focus is. */
function modAlt(key: string) {
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key,
    code: CODES[key],
    altKey: true,
    ...MOD(),
  });
}

describe("the split's keys (ac-1)", { timeout: 30_000 }, () => {
  it("Mod+Alt+1 and 2 put the cursor in that pane's message box", async () => {
    await openSplit();
    await composer("secondary");
    act(() => modAlt("2"));
    await waitFor(() => expect(document.activeElement?.id).toBe("kaiju-composer-2"));
    expect(focusedPane()).toBe("secondary");
    act(() => modAlt("1"));
    await waitFor(() => expect(document.activeElement?.id).toBe("kaiju-composer"));
    expect(focusedPane()).toBe("primary");
  });

  it("with one conversation the split's keys do nothing at all (no reason, the key left alone)", async () => {
    const { a } = threads();
    openApp(fake, a);
    const input = await composer("primary");
    input.focus();
    for (const key of ["1", "2", "x", "."]) {
      const ev = new KeyboardEvent("keydown", {
        key,
        code: CODES[key] ?? "",
        altKey: true,
        bubbles: true,
        cancelable: true,
        ...MOD(),
      });
      act(() => {
        input.dispatchEvent(ev);
      });
      expect(ev.defaultPrevented).toBe(false);
    }
    expect(statusText()).toBe("");
  });

  it.each([
    ["x", "ź", "KeyX"],
    ["2", "~", "Digit2"],
  ])("AltGr+%s types %s in the message box: no shortcut, no notice", async (_key, char, code) => {
    if (isMacPlatform()) return;
    await openSplit();
    const input = await composer("primary");
    input.focus();
    const press = (altGraph: boolean) => {
      const ev = new KeyboardEvent("keydown", {
        key: char,
        code,
        altKey: true,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      if (altGraph)
        Object.defineProperty(ev, "getModifierState", { value: (m: string) => m === "AltGraph" });
      act(() => {
        input.dispatchEvent(ev);
      });
      return ev;
    };
    // AltGr reported, or a layout that does not report it: the character is typing either way.
    expect(press(true).defaultPrevented).toBe(false);
    expect(press(false).defaultPrevented).toBe(false);
    expect(document.querySelector('[data-kaiju-pane="secondary"]')).not.toBeNull();
    expect(focusedPane()).toBe("primary");
    expect(statusText()).toBe("");
  });

  it("Mod+Alt+. collapses the focused pane and opens it again; Mod+Alt+2 opens a collapsed pane", async () => {
    windowWidth(1200);
    await openSplit();
    (await composer("secondary")).focus();
    act(() => modAlt("2"));
    await waitFor(() => expect(focusedPane()).toBe("secondary"));
    act(() => modAlt("."));
    await waitFor(() => expect(split().dataset.kaijuSplitCollapsed).toBe("secondary"));
    act(() => modAlt("."));
    await waitFor(() => expect(split().dataset.kaijuSplitCollapsed).toBeUndefined());
    act(() => modAlt("."));
    await waitFor(() => expect(split().dataset.kaijuSplitCollapsed).toBe("secondary"));
    act(() => modAlt("1"));
    await waitFor(() => expect(focusedPane()).toBe("primary"));
    act(() => modAlt("2"));
    await waitFor(() => expect(split().dataset.kaijuSplitCollapsed).toBeUndefined());
    await waitFor(() => expect(document.activeElement?.id).toBe("kaiju-composer-2"));
  });

  it("Mod+Alt+X closes the focused pane", async () => {
    const { a } = await openSplit();
    act(() => modAlt("2"));
    await waitFor(() => expect(focusedPane()).toBe("secondary"));
    act(() => modAlt("x"));
    await waitFor(() => expect(document.querySelector('[data-kaiju-pane="secondary"]')).toBeNull());
    expect(window.location.search).toBe(`?thread=${a}`);
  });

  it("Mod+Alt+\\ lists the conversations to open in split, in the palette", async () => {
    const { a } = threads();
    openApp(fake, a);
    await composer("primary");
    act(() => modAlt("\\"));
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    const list = within(palette).getByRole("listbox", { name: "Open in split" });
    const option = await within(list).findByRole("option", { name: /Older notes/ });
    expect(within(list).queryByRole("option", { name: /Quarterly report/ })).toBeNull();
    await userEvent.setup().click(option);
    await waitFor(() => within(pane("secondary")).getByText("hello from the notes"), WAIT);
  });

  it("the sheet lists them under Two conversations", async () => {
    const { a } = threads();
    openApp(fake, a);
    await composer("primary");
    act(() => {
      fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    });
    const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    const list = within(sheet).getByRole("list", { name: "Two conversations shortcuts" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.firstChild?.textContent),
    ).toEqual([
      "Go to the first conversation",
      "Go to the second conversation",
      "Open a conversation in split",
      "Close the focused pane",
      "Collapse or expand the focused pane",
    ]);
  });
});

describe("announcements name the conversation (ac-1)", { timeout: 30_000 }, () => {
  it("a message sent in the second pane is announced with its title", async () => {
    await openSplit();
    const input = await composer("secondary");
    await userEvent.setup().type(input, "and another thing{Enter}");
    await waitFor(
      () =>
        expect(
          pane("secondary")
            .querySelector("[data-kaiju-announcer]")
            ?.textContent?.replace(/\u00a0/g, ""),
        ).toMatch(/^Quick question: Message sent\.$|^Quick question: The agent is working/),
      WAIT,
    );
  });

  it("an approval waiting and a failed run in the second pane say which conversation", async () => {
    const { b } = await openSplit();
    const input = await composer("secondary");
    await userEvent.setup().type(input, "go{Enter}");
    await waitFor(() => expect(fake.activeRun(b)).toBeDefined(), WAIT);
    const runId = must(fake.activeRun(b)).run_id;
    await waitFor(() => expect(fake.openStreams.some((st) => st.runId === runId)).toBe(true));
    fake.agent.toolCall(runId, "tc1", "bash", { command: "rm -rf build" }, "m1");
    fake.requestApproval(runId, {
      approval_id: "00000000-0000-4000-8000-000900000919",
      tool_call_id: "tc1",
      tool: "bash",
      input: { command: "rm -rf build" },
      risk: "write",
      reasons: [{ code: "risk_write", stage: "risk_class", message: "Changes files." }],
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const spoken = () =>
      pane("secondary")
        .querySelector("[data-kaiju-announcer]")
        ?.textContent?.replace(/\u00a0/g, "");
    await waitFor(() => expect(spoken()).toBe("Quick question: Waiting for your approval."), WAIT);
    fake.agent.fail(runId, "boom", "It broke");
    await waitFor(() => expect(spoken()).toBe("Quick question: The run failed."), WAIT);
    const alert = await within(pane("secondary")).findByRole("alert", undefined, WAIT);
    expect(alert.textContent).toContain("Quick question: The run failed: It broke");
  });

  it("opening a split announces nothing again in the first pane", async () => {
    const { a, b } = threads();
    openApp(fake, a);
    const input = await composer("primary");
    await userEvent.setup().type(input, "more{Enter}");
    const region = () => must(pane("primary").querySelector("[data-kaiju-announcer]"));
    await waitFor(() => expect(region().textContent).not.toBe(""), WAIT);
    await waitFor(() => expect(fake.activeRun(a)).toBeUndefined(), WAIT).catch(() => {});
    const before = region().textContent;
    act(() => {
      window.history.pushState(null, "", `/?thread=${a}&thread2=${b}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() => within(pane("secondary")).getByText("hello from the question"), WAIT);
    expect(region().textContent).toBe(before);
  });

  it("one conversation's announcements stay as they were", async () => {
    const { a } = threads();
    openApp(fake, a);
    const input = await composer("primary");
    await userEvent.setup().type(input, "more{Enter}");
    await waitFor(
      () =>
        expect(
          pane("primary")
            .querySelector("[data-kaiju-announcer]")
            ?.textContent?.replace(/\u00a0/g, ""),
        ).toMatch(/^(Message sent\.|The agent is working on your message\.)$/),
      WAIT,
    );
  });
});

describe("the Threads panel and the tab's title (ac-2)", { timeout: 30_000 }, () => {
  it("marks both threads on screen with their pane", async () => {
    const { a, b, c } = await openSplit();
    const panel = await openThreadsPanel();
    const row = (id: string) =>
      waitFor(() =>
        must(panel.querySelector<HTMLElement>(`[data-kaiju-thread="${id}"] > :first-child`)),
      );
    expect((await row(a)).dataset.kaijuOnScreen).toBe("1");
    expect((await row(b)).dataset.kaijuOnScreen).toBe("2");
    expect((await row(b)).getAttribute("aria-current")).toBe("true");
    expect((await row(c)).dataset.kaijuOnScreen).toBeUndefined();
    expect(
      within(panel)
        .getByRole("button", { name: "Quick question" })
        .getAttribute("aria-describedby"),
    ).toBeTruthy();
    expect(within(await row(b)).getByText("On screen, conversation 2 of 2")).toBeTruthy();
  });

  it("names both conversations in the tab's title, and one again once the split closes", async () => {
    await openSplit();
    await waitFor(() => expect(document.title).toMatch(/^Quarterly report \| Quick question/));
    act(() => modAlt("2"));
    await waitFor(() => expect(focusedPane()).toBe("secondary"));
    act(() => modAlt("x"));
    await waitFor(() => expect(document.title).toMatch(/^Quarterly report(?! \|)/));
  });
});

describe("a collapsed pane is not seen (spec §4.4)", { timeout: 30_000 }, () => {
  it("passes a collapsed pane's thread, and the collapsed column's, as not seen", async () => {
    windowWidth(1200);
    const onScreen = vi.spyOn(ThreadActivityStore.prototype, "setOnScreen");
    const { a, b } = await openSplit();
    await waitFor(() => expect(onScreen).toHaveBeenLastCalledWith([a, b], []));
    act(() => modAlt("2"));
    await waitFor(() => expect(focusedPane()).toBe("secondary"));
    act(() => modAlt("."));
    await waitFor(() => expect(onScreen).toHaveBeenLastCalledWith([a, b], [b]));
    act(() => modAlt("."));
    await waitFor(() => expect(onScreen).toHaveBeenLastCalledWith([a, b], []));
    act(() => modAlt("x"));
    await waitFor(() => expect(onScreen).toHaveBeenLastCalledWith(a, []));
    // One conversation: the column collapsed (an artifact open, KOBE-913) is not seen either.
    const list = await within(pane("primary")).findByRole(
      "navigation",
      { name: "Artifacts and files in this conversation" },
      WAIT,
    );
    await userEvent.setup().click(within(list).getByRole("button", { name: "Open artifact Plan" }));
    await screen.findByRole("tab", { name: "Plan", selected: true }, WAIT);
    await userEvent
      .setup()
      .click(within(pane("primary")).getByRole("button", { name: "Collapse the conversation" }));
    await waitFor(() => expect(onScreen).toHaveBeenLastCalledWith(a, [a]));
  });
});

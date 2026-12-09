// @vitest-environment happy-dom
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THREAD_DRAG_TYPE } from "../../lib/chat/organize";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { PREFERENCES_PATH } from "../../lib/shell/preferences";
import { isMacPlatform } from "../../lib/shell/shortcuts";
import { must } from "../../lib/testing/must";
import { openApp, openRowMenu } from "./testing";
import { resetComposerFocusForTests } from "./use-composer-focus";

/**
 * Split conversations SC-B (KOBE-917): stacked by default, side by side with the artifact column
 * closed at 1,280 px and wider, the member's switch and divider saved per band (ac-1); Open in
 * split from the row menu, the palette and a drop on the column, New conversation in split, close
 * pane (ac-2); below 820 px one pane and a switch (ac-3).
 */
let fake: FakeKaiju;
const WAIT = { timeout: 10_000 };

beforeEach(() => {
  // Each case is a fresh page load: no focus request carried over from the last one.
  resetComposerFocusForTests();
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

/** The window is `px` wide for every media query the shell reads. */
function windowWidth(px: number) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: Number(/width >= (\d+)px/.exec(query)?.[1] ?? Infinity) <= px,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

const split = () => must(document.querySelector<HTMLElement>("[data-kaiju-split]"));
const paneBox = (which: "primary" | "secondary") =>
  document.querySelector<HTMLElement>(`[data-kaiju-split-pane="${which}"]`);
const pane = (which: "primary" | "secondary") =>
  must(document.querySelector<HTMLElement>(`[data-kaiju-pane="${which}"]`));
const puts = () => fake.requests.filter((r) => r.method === "PUT" && r.path === PREFERENCES_PATH);

function twoThreads() {
  const a = fake.addThread("Quarterly report");
  fake.addEntry(a, null, { role: "user", content: "hello from the report" });
  const b = fake.addThread("Quick question");
  fake.addEntry(b, null, { role: "user", content: "hello from the question" });
  return { a, b };
}

async function openSplit(a: string, b: string) {
  openApp(fake, undefined, undefined, `?thread=${a}&thread2=${b}`);
  await waitFor(() => within(pane("secondary")).getByText("hello from the question"), WAIT);
  await waitFor(() => within(pane("primary")).getByText("hello from the report"), WAIT);
}

/** Opens a pane's Split menu and picks `item`. */
async function splitMenu(which: "primary" | "secondary", item: string) {
  const user = userEvent.setup();
  await user.click(within(pane(which)).getByRole("button", { name: "Split" }));
  const menu = await screen.findByRole("menu", { name: "Split" });
  await user.click(within(menu).getByRole("menuitem", { name: item }));
}

describe("arrangement (ac-1)", { timeout: 30_000 }, () => {
  it("is stacked below 1,280 px, and the member's switch is saved for the band", async () => {
    windowWidth(1200);
    const { a, b } = twoThreads();
    await openSplit(a, b);
    expect(split().dataset.kaijuSplit).toBe("stacked");
    expect(screen.getByRole("separator", { name: "Resize the two conversations" })).toBeTruthy();
    await splitMenu("primary", "Side by side");
    await waitFor(() => expect(split().dataset.kaijuSplit).toBe("side_by_side"));
    await waitFor(() => expect(puts()).toHaveLength(1), { timeout: 3000 });
    expect(puts()[0]?.body).toEqual({ split_panes: { wide: { arrangement: "side_by_side" } } });
  });

  it("starts side by side at 1,280 px and wider with the artifact column closed", async () => {
    windowWidth(1400);
    const { a, b } = twoThreads();
    await openSplit(a, b);
    await waitFor(() => expect(split().dataset.kaijuSplit).toBe("side_by_side"));
  });

  it("applies the stored arrangement and divider of the band", async () => {
    windowWidth(1400);
    fake.preferences = { split_panes: { wide: { arrangement: "stacked", stacked: 0.3 } } };
    const { a, b } = twoThreads();
    await openSplit(a, b);
    await waitFor(() => expect(split().dataset.kaijuSplit).toBe("stacked"));
    expect(split().style.getPropertyValue("--kaiju-split-first")).toBe("30%");
  });

  it("saves the divider moved with the keys; Enter puts it back to half", async () => {
    windowWidth(1200);
    const { a, b } = twoThreads();
    await openSplit(a, b);
    const divider = screen.getByRole("separator", { name: "Resize the two conversations" });
    expect(divider.getAttribute("aria-orientation")).toBe("horizontal");
    // happy-dom lays nothing out: the panes measure 0, so End is the one key with a known value.
    vi.spyOn(split(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 1000));
    fireEvent.keyDown(divider, { key: "End" });
    await waitFor(() => expect(puts()).toHaveLength(1), { timeout: 3000 });
    expect(puts()[0]?.body).toEqual({ split_panes: { wide: { stacked: 0.8 } } });
    fireEvent.keyDown(divider, { key: "Enter" });
    await waitFor(() => expect(split().style.getPropertyValue("--kaiju-split-first")).toBe("50%"));
  });
});

describe("opening and closing (ac-2)", { timeout: 30_000 }, () => {
  it("Open in split in a Threads panel row opens it in the second pane and closes the panel", async () => {
    const { a, b } = twoThreads();
    openApp(fake, a);
    await waitFor(() => within(pane("primary")).getByText("hello from the report"), WAIT);
    const menu = await openRowMenu("Actions for Quick question");
    await userEvent.setup().click(within(menu).getByRole("menuitem", { name: "Open in split" }));
    await waitFor(() => within(pane("secondary")).getByText("hello from the question"), WAIT);
    expect(window.location.search).toBe(`?thread=${a}&thread2=${b}`);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Threads" })).toBeNull());
    // The second pane's composer takes the focus once the panel has closed (up to 1.5 s).
    await waitFor(
      () => expect(pane("secondary").hasAttribute("data-kaiju-pane-focused")).toBe(true),
      WAIT,
    );
  });

  it("the row of a thread on screen says so", async () => {
    const { a } = twoThreads();
    openApp(fake, a);
    await waitFor(() => within(pane("primary")).getByText("hello from the report"), WAIT);
    const menu = await openRowMenu("Actions for Quarterly report");
    const item = within(menu).getByRole("menuitem", { name: "Open in split" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
  });

  it("the palette's Open in split lists the other conversations", async () => {
    const { a, b } = twoThreads();
    openApp(fake, a);
    await waitFor(() => within(pane("primary")).getByText("hello from the report"), WAIT);
    const mod = isMacPlatform() ? { metaKey: true } : { ctrlKey: true };
    fireEvent.keyDown(document.body, { key: "k", code: "KeyK", ...mod });
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    const user = userEvent.setup();
    await user.keyboard("open in split{Enter}");
    await waitFor(() => within(palette).getByText("Quick question"));
    expect(within(palette).queryByText("Quarterly report")).toBeNull();
    await user.keyboard("{Enter}");
    await waitFor(() => within(pane("secondary")).getByText("hello from the question"), WAIT);
    expect(window.location.search).toBe(`?thread=${a}&thread2=${b}`);
  });

  it("a thread dropped on the lower half opens in split, on the upper half in the first pane", async () => {
    windowWidth(1200);
    const { a, b } = twoThreads();
    const c = fake.addThread("Older");
    fake.addEntry(c, null, { role: "user", content: "hello from older" });
    openApp(fake, a);
    await waitFor(() => within(pane("primary")).getByText("hello from the report"), WAIT);
    vi.spyOn(split(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 1000));
    // happy-dom's DragEvent is a plain Event: the pointer's place is set on the event itself.
    const drag = (type: "dragOver" | "drop", id: string, clientY: number) => {
      const init = {
        dataTransfer: { types: [THREAD_DRAG_TYPE], getData: () => id, dropEffect: "none" },
      };
      const event = createEvent[type](split(), init);
      Object.defineProperties(event, { clientX: { value: 100 }, clientY: { value: clientY } });
      fireEvent(split(), event);
    };
    drag("dragOver", b, 800);
    expect(document.querySelector("[data-kaiju-split-drop]")?.textContent).toBe("Open in split");
    drag("drop", b, 800);
    await waitFor(() => within(pane("secondary")).getByText("hello from the question"), WAIT);
    drag("dragOver", c, 100);
    drag("drop", c, 100);
    await waitFor(() => within(pane("primary")).getByText("hello from older"), WAIT);
    expect(window.location.search).toBe(`?thread=${c}&thread2=${b}`);
  });

  it("New conversation in split starts an empty second pane (SC-7)", async () => {
    const { a } = twoThreads();
    openApp(fake, a);
    await waitFor(() => within(pane("primary")).getByText("hello from the report"), WAIT);
    await splitMenu("primary", "New conversation in split");
    await waitFor(() =>
      expect(document.getElementById("kaiju-thread-title-2")?.textContent).toBe("New conversation"),
    );
    expect(pane("secondary").hasAttribute("data-kaiju-pane-focused")).toBe(true);
    expect(window.location.search).toBe(`?thread=${a}`);
  });

  it("× closes a pane; closing the first moves the second's conversation into it", async () => {
    const { a, b } = twoThreads();
    await openSplit(a, b);
    const user = userEvent.setup();
    await user.click(within(pane("secondary")).getByRole("button", { name: "Close this pane" }));
    await waitFor(() => expect(paneBox("secondary")).toBeNull());
    expect(window.location.search).toBe(`?thread=${a}`);
    expect(within(pane("primary")).queryByRole("button", { name: "Close this pane" })).toBeNull();
    cleanup();
    await openSplit(a, b);
    await user.click(within(pane("primary")).getByRole("button", { name: "Close this pane" }));
    await waitFor(() => expect(paneBox("secondary")).toBeNull());
    await waitFor(() => within(pane("primary")).getByText("hello from the question"), WAIT);
    expect(window.location.search).toBe(`?thread=${b}`);
  });
});

describe(
  "closing the first pane keeps a second-pane draft (KOBE-940 ac-2)",
  { timeout: 30_000 },
  () => {
    it("the new conversation's text moves into the first pane", async () => {
      const { a } = twoThreads();
      openApp(fake, a);
      await waitFor(() => within(pane("primary")).getByText("hello from the report"), WAIT);
      await splitMenu("primary", "New conversation in split");
      const user = userEvent.setup();
      const second = await waitFor(() => {
        const box = within(pane("secondary")).getByLabelText("Message") as HTMLTextAreaElement;
        expect(box.disabled).toBe(false);
        return box;
      }, WAIT);
      await user.click(second);
      await user.keyboard("a draft worth keeping");
      await user.click(within(pane("primary")).getByRole("button", { name: "Close this pane" }));
      await waitFor(() => expect(paneBox("secondary")).toBeNull());
      await waitFor(
        () =>
          expect(
            (within(pane("primary")).getByLabelText("Message") as HTMLTextAreaElement).value,
          ).toBe("a draft worth keeping"),
        WAIT,
      );
      expect(window.location.search).toBe("");
    });

    it("replaces the first pane's own new-conversation text", async () => {
      openApp(fake);
      await screen.findByLabelText("Message", undefined, WAIT);
      await splitMenu("primary", "New conversation in split");
      const user = userEvent.setup();
      const box = (which: "primary" | "secondary") =>
        waitFor(() => {
          const input = within(pane(which)).getByLabelText("Message") as HTMLTextAreaElement;
          expect(input.disabled).toBe(false);
          return input;
        }, WAIT);
      await user.click(await box("primary"));
      await user.keyboard("closed with its pane");
      await user.click(await box("secondary"));
      await user.keyboard("the one to keep");
      await user.click(within(pane("primary")).getByRole("button", { name: "Close this pane" }));
      await waitFor(() => expect(paneBox("secondary")).toBeNull());
      await waitFor(async () => expect((await box("primary")).value).toBe("the one to keep"), WAIT);
    });
  },
);

describe("below 820 px (ac-3)", { timeout: 30_000 }, () => {
  it("shows one pane and a switch to the other; both stay mounted", async () => {
    windowWidth(800);
    const { a, b } = twoThreads();
    await openSplit(a, b);
    expect(split().dataset.kaijuSplit).toBe("switcher");
    expect(screen.queryByRole("separator", { name: "Resize the two conversations" })).toBeNull();
    expect(must(paneBox("primary")).hidden).toBe(false);
    expect(must(paneBox("secondary")).hidden).toBe(true);
    const user = userEvent.setup();
    await user.click(
      within(pane("primary")).getByRole("button", { name: /^Show the other conversation/ }),
    );
    await waitFor(() => expect(must(paneBox("secondary")).hidden).toBe(false));
    expect(must(paneBox("primary")).hidden).toBe(true);
    act(() => {});
  });
});

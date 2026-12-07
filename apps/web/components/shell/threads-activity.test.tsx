// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { DESKTOP_WIDTH, resizeWindow } from "../../lib/testing/viewport";
import { ChatApp } from "../chat/chat-app";
import { composer, openThreads } from "../chat/testing";

/**
 * KOBE-915: the Threads panel shows where the activity behind the Threads button's red dot is. A
 * row with new activity has the button's red dot beside its title (running stays green, an
 * approval amber), the folders holding such a thread (tree and phone dropdown) show it too, with
 * the count in words, and Next new activity opens the next one.
 */
let fake: FakeKaiju;
const WAIT = { timeout: 10_000 };

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  resizeWindow(DESKTOP_WIDTH);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(threadId: string) {
  window.history.replaceState(null, "", `/?thread=${threadId}`);
  let n = 0;
  render(
    <ChatApp
      fetchFn={fake.fetch}
      eventSource={fake.eventSource}
      newKey={() => `key-${++n}`}
      reopenDelayMs={() => 0}
      activityPollMs={30}
    />,
  );
  await composer();
  return openThreads();
}

const threadsButton = () =>
  must(document.querySelector<HTMLElement>('[data-rail-header] [data-command="rail-threads"]'));

/** A filed thread (folded away in Sub under Top) whose run ran and ended while off screen. */
function filedNightly() {
  const top = fake.folders.add("Top");
  const sub = fake.folders.add("Sub", top);
  const here = fake.addThread("Here");
  const nightly = fake.addThread("Nightly");
  Object.assign(must(fake.threads.get(nightly)), { folder_id: sub, status: "running" });
  return { top, sub, here, nightly };
}

describe("the Threads panel's activity dots (KOBE-915)", () => {
  it("marks the folders holding a thread with activity, then its row with the button's red dot (ac-1, ac-2, ac-3)", async () => {
    const { here, nightly } = filedNightly();
    const panel = await open(here);
    const tree = within(panel);
    // Running: the folded Top shows it, with the count in its name; Current has none.
    const top = await tree.findByRole("treeitem", { name: "Top, 1 with new activity" }, WAIT);
    expect(top.querySelector("[data-kaiju-new-activity]")).not.toBeNull();
    expect(
      tree.getByRole("treeitem", { name: "Current" }).querySelector("[data-kaiju-new-activity]"),
    ).toBeNull();
    await waitFor(() =>
      expect(threadsButton().getAttribute("data-kaiju-activity")).toBe("running"),
    );

    // The run ends off screen: new activity, still in Top; Top opened, Sub has it, Top no longer.
    must(fake.threads.get(nightly)).status = "idle";
    await waitFor(() => expect(threadsButton().getAttribute("data-kaiju-activity")).toBe("unread"));
    const user = userEvent.setup();
    await user.click(must(top.querySelector("button")));
    const sub = await tree.findByRole("treeitem", { name: "Sub, 1 with new activity" }, WAIT);
    expect(tree.getByRole("treeitem", { name: "Top" })).toBeTruthy();

    // Sub's row: the red dot beside the title, named for screen readers.
    await user.click(sub);
    const row = await tree.findByRole(
      "button",
      { name: "Nightly", description: "New activity" },
      WAIT,
    );
    const li = must(row.closest("li"));
    expect(li.querySelector("[data-kaiju-new-activity]")).not.toBeNull();
    expect(li.querySelector("[data-status-dot]")).toBeNull();

    // Next new activity opens it; the dots clear.
    await user.click(tree.getByRole("button", { name: "Next new activity" }));
    await waitFor(() => expect(window.location.search).toBe(`?thread=${nightly}`), WAIT);
    await waitFor(() => expect(threadsButton().getAttribute("data-kaiju-activity")).toBe("idle"));
    const again = await openThreads();
    expect(within(again).queryByRole("button", { name: "Next new activity" })).toBeNull();
    expect(again.querySelector("[data-kaiju-new-activity]")).toBeNull();
  });

  it("marks the phone dropdown's options in words (ac-2)", async () => {
    resizeWindow(390);
    const { here, sub } = filedNightly();
    const panel = await open(here);
    const select = (await within(panel).findByRole(
      "combobox",
      { name: "Show threads in" },
      WAIT,
    )) as HTMLSelectElement;
    await waitFor(() =>
      expect([...select.options].map((o) => o.textContent)).toEqual([
        "Current (1)",
        "   Archived (0)",
        "Top (0)",
        "   Sub (1) ● 1 new",
        "Deleted (0)",
      ]),
    );
    expect(select.querySelector(`option[value="folder:${sub}"]`)).not.toBeNull();
  });

  it("offers no Next new activity while no thread has any", async () => {
    const here = fake.addThread("Here");
    fake.addThread("Quiet");
    const panel = await open(here);
    await within(panel).findByRole("button", { name: "Quiet" }, WAIT);
    expect(within(panel).queryByRole("button", { name: "Next new activity" })).toBeNull();
    expect(screen.queryByText("Next new activity")).toBeNull();
  });
});

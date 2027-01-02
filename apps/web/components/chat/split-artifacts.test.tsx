// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readTabs, tabsKey } from "../../lib/chat/canvas-tabs";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { openApp, streaming } from "./testing";
import { resetComposerFocusForTests } from "./use-composer-focus";

/**
 * KOBE-947: the canvas lists the open artifacts of the conversations on screen (both
 * panes: the union; one collapsed or closed: the other's), a new conversation in either pane
 * starts with none and never takes the other pane's (no remembered tabs, no `viewing` on its
 * first message), and opening or closing a tab tags or untags only the pane's own thread.
 */
let fake: FakeKaiju;
const WAIT = { timeout: 10_000 };
const enc = (s: string) => new TextEncoder().encode(s);

beforeEach(() => {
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
const tabTitles = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[role="tablist"][aria-label="Open artifacts"] [role="tab"]',
    ),
  ].map((t) => t.textContent);
const remembered = (thread: string) => readTabs(tabsKey(fake.teamId, thread)).open;
const messageBox = (which: "primary" | "secondary") =>
  waitFor(() => {
    const input = within(pane(which)).getByLabelText("Message") as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);
    return input;
  }, WAIT);

/** A thread whose column remembers `path` open (as this browser would). */
function threadWithFile(title: string, path: string, says: string) {
  fake.workspaceFiles.set(path, enc(`# ${path}\n`));
  const thread = fake.addThread(title);
  const u = fake.addEntry(thread, null, { role: "user", content: says });
  fake.addEntry(thread, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
  const tab = `file:${path}`;
  localStorage.setItem(tabsKey(fake.teamId, thread), JSON.stringify({ open: [tab], active: tab }));
  return thread;
}

async function splitMenu(which: "primary" | "secondary", item: string) {
  const user = userEvent.setup();
  await user.click(within(pane(which)).getByRole("button", { name: "Split" }));
  const menu = await screen.findByRole("menu", { name: "Split" });
  await user.click(within(menu).getByRole("menuitem", { name: item }));
}

describe("a new conversation in split (ac-1)", { timeout: 30_000 }, () => {
  it("New conversation in split has no tabs and its first message carries no `viewing`", async () => {
    windowWidth(1400);
    const a = threadWithFile("Notes", "notes.md", "hello from notes");
    openApp(fake, a);
    await waitFor(() => expect(tabTitles()).toEqual(["notes.md"]), WAIT);
    await within(pane("primary")).findByText("Viewing notes.md", undefined, WAIT);
    await splitMenu("primary", "New conversation in split");
    await waitFor(() =>
      expect(document.getElementById("kaiju-thread-title-2")?.textContent).toBe("New conversation"),
    );
    // The column still shows the first pane's file: it is on screen.
    expect(tabTitles()).toEqual(["notes.md"]);
    // The new conversation does not view it.
    expect(within(pane("secondary")).queryByText("Viewing notes.md")).toBeNull();
    const user = userEvent.setup();
    await user.type(await messageBox("secondary"), "Fresh start{Enter}");
    await waitFor(() => expect(fake.submittedBodies).toHaveLength(1), WAIT);
    expect(fake.submittedBodies[0]?.viewing).toBeUndefined();
    const created = await waitFor(() => {
      const id = new URLSearchParams(window.location.search).get("thread2");
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      return must(id);
    }, WAIT);
    expect(remembered(created)).toEqual([]);
    expect(remembered(a)).toEqual(["file:notes.md"]);
    // The first pane still sends its own viewed file.
    await user.type(await messageBox("primary"), "Tidy{Enter}");
    await waitFor(() => expect(fake.submittedBodies).toHaveLength(2), WAIT);
    expect(fake.submittedBodies[1]?.viewing).toEqual({ path: "notes.md" });
  });

  it("a new conversation in the first pane does not take the second pane's tabs", async () => {
    windowWidth(1400);
    const b = threadWithFile("Other", "other.md", "hello from other");
    openApp(fake, undefined, undefined, `?thread2=${b}`);
    await waitFor(() => within(pane("secondary")).getByText("hello from other"), WAIT);
    await waitFor(() => expect(tabTitles()).toEqual(["other.md"]), WAIT);
    expect(within(pane("primary")).queryByText("Viewing other.md")).toBeNull();
    const user = userEvent.setup();
    await user.type(await messageBox("primary"), "Fresh start{Enter}");
    await waitFor(() => expect(fake.submittedBodies).toHaveLength(1), WAIT);
    expect(fake.submittedBodies[0]?.viewing).toBeUndefined();
    const created = await waitFor(() => {
      const id = new URLSearchParams(window.location.search).get("thread");
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      return must(id);
    }, WAIT);
    expect(remembered(created)).toEqual([]);
    expect(remembered(b)).toEqual(["file:other.md"]);
  });
});

describe("the column follows the panes on screen (ac-2)", { timeout: 30_000 }, () => {
  it("lists both panes' tabs; one collapsed or closed: the other's", async () => {
    windowWidth(1400);
    const a = threadWithFile("Notes", "notes.md", "hello from notes");
    const b = threadWithFile("Other", "other.md", "hello from other");
    openApp(fake, undefined, undefined, `?thread=${a}&thread2=${b}`);
    await waitFor(() => within(pane("secondary")).getByText("hello from other"), WAIT);
    await waitFor(() => expect(tabTitles()).toEqual(["notes.md", "other.md"]), WAIT);
    const user = userEvent.setup();
    await user.click(
      within(pane("primary")).getByRole("button", { name: "Collapse this conversation" }),
    );
    await waitFor(() => expect(tabTitles()).toEqual(["other.md"]));
    const strip = must(
      pane("primary").querySelector<HTMLElement>("[data-conversation-strip] button"),
    );
    await user.click(strip);
    await waitFor(() => expect(tabTitles()).toEqual(["notes.md", "other.md"]));
    await user.click(within(pane("secondary")).getByRole("button", { name: "Close this pane" }));
    await waitFor(() => expect(tabTitles()).toEqual(["notes.md"]));
    // Nothing was untagged on the way.
    expect(remembered(a)).toEqual(["file:notes.md"]);
    expect(remembered(b)).toEqual(["file:other.md"]);
  });
});

describe("opening and closing tags the pane's own thread (ac-3)", { timeout: 30_000 }, () => {
  it("an artifact opened in the second pane is remembered there only; closing untags it", async () => {
    windowWidth(1400);
    const a = threadWithFile("Notes", "notes.md", "hello from notes");
    const b = fake.addThread("Plans");
    const u = fake.addEntry(b, null, { role: "user", content: "hello from plans" });
    fake.addEntry(b, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
    const plan = fake.addArtifact(b, { kind: "markdown", title: "Plan", versions: ["Plan body"] });
    openApp(fake, undefined, undefined, `?thread=${a}&thread2=${b}`);
    await waitFor(() => within(pane("secondary")).getByText("hello from plans"), WAIT);
    const list = await within(pane("secondary")).findByRole(
      "navigation",
      { name: "Artifacts and files in this conversation" },
      WAIT,
    );
    const user = userEvent.setup();
    await user.click(within(list).getByRole("button", { name: "Open artifact Plan" }));
    await screen.findByRole("tab", { name: "Plan", selected: true }, WAIT);
    expect(tabTitles()).toEqual(["notes.md", "Plan"]);
    await waitFor(() => expect(remembered(b)).toEqual([plan]));
    expect(remembered(a)).toEqual(["file:notes.md"]);
    // The viewed file belongs to the first pane: the second shows no Viewing chip.
    await user.click(screen.getByRole("tab", { name: "notes.md" }));
    await within(pane("primary")).findByText("Viewing notes.md", undefined, WAIT);
    expect(within(pane("secondary")).queryByText("Viewing notes.md")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Close Plan" }));
    await waitFor(() => expect(tabTitles()).toEqual(["notes.md"]));
    expect(remembered(b)).toEqual([]);
    expect(remembered(a)).toEqual(["file:notes.md"]);
  });
});

describe("each pane's own stack of files (KOBE-1225)", { timeout: 30_000 }, () => {
  it("counts and opens its own conversation's files only", async () => {
    windowWidth(1400);
    const threads = (["left", "right"] as const).map((side, i) => {
      const t = fake.addThread(side);
      const u = fake.addEntry(t, null, { role: "user", content: `hello from ${side}` });
      fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
      for (let n = 0; n < 4 + i; n++) {
        fake.addArtifact(t, { kind: "markdown", title: `${side} ${n}`, versions: ["body"] });
      }
      return t;
    });
    openApp(fake, undefined, undefined, `?thread=${threads[0]}&thread2=${threads[1]}`);
    const user = userEvent.setup();
    await waitFor(() => within(pane("secondary")).getByText("hello from right"), WAIT);
    await within(pane("primary")).findByRole("button", { name: "4 artifacts" }, WAIT);
    await user.click(
      await within(pane("secondary")).findByRole("button", { name: "5 artifacts" }, WAIT),
    );
    const list = await screen.findByRole("dialog", {
      name: "Artifacts and files in this conversation",
    });
    expect(within(list).getAllByRole("button")).toHaveLength(5);
    await user.click(within(list).getByRole("button", { name: "Open artifact right 2" }));
    await waitFor(() => expect(tabTitles()).toEqual(["right 2"]), WAIT);
    expect(remembered(must(threads[0]))).toEqual([]);
  });
});

describe("the second pane's run (review MEDIUM)", { timeout: 30_000 }, () => {
  it("refreshes an open artifact's content when the second pane's agent updates it", async () => {
    windowWidth(1400);
    const a = threadWithFile("Notes", "notes.md", "hello from notes");
    const b = fake.addThread("Plans");
    const u = fake.addEntry(b, null, { role: "user", content: "hello from plans" });
    fake.addEntry(b, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
    const plan = fake.addArtifact(b, { kind: "markdown", title: "Plan", versions: ["v-one"] });
    openApp(fake, undefined, undefined, `?thread=${a}&thread2=${b}`);
    await waitFor(() => within(pane("secondary")).getByText("hello from plans"), WAIT);
    const list = await within(pane("secondary")).findByRole(
      "navigation",
      { name: "Artifacts and files in this conversation" },
      WAIT,
    );
    const user = userEvent.setup();
    await user.click(within(list).getByRole("button", { name: "Open artifact Plan" }));
    const region = await screen.findByRole("region", { name: "Plan" }, WAIT);
    expect(await within(region).findByText("v-one", undefined, WAIT)).toBeTruthy();
    await user.type(await messageBox("secondary"), "Revise the plan{Enter}");
    await waitFor(() => expect(fake.activeRun(b)).toBeDefined(), WAIT);
    const runId = must(fake.activeRun(b)).run_id;
    await streaming(fake, runId);
    must(fake.artifacts.get(plan)).versions.push("v-two");
    fake.emit(runId, "artifact.updated", { artifact_id: plan, version: 2 });
    expect(await within(region).findByText("v-two", undefined, WAIT)).toBeTruthy();
  });
});

describe("the Viewing chip per pane (review LOW)", { timeout: 30_000 }, () => {
  it("removing it in one pane leaves the other pane sending the same file", async () => {
    windowWidth(1400);
    const a = threadWithFile("Notes", "notes.md", "hello from notes");
    const b = threadWithFile("Other", "notes.md", "hello from other");
    openApp(fake, undefined, undefined, `?thread=${a}&thread2=${b}`);
    await waitFor(() => expect(tabTitles()).toEqual(["notes.md"]), WAIT);
    await within(pane("primary")).findByText("Viewing notes.md", undefined, WAIT);
    await within(pane("secondary")).findByText("Viewing notes.md", undefined, WAIT);
    const user = userEvent.setup();
    await user.click(
      within(pane("primary")).getByRole("button", { name: "Don't send notes.md with the message" }),
    );
    expect(within(pane("primary")).queryByText("Viewing notes.md")).toBeNull();
    expect(within(pane("secondary")).getByText("Viewing notes.md")).toBeTruthy();
    await user.type(await messageBox("secondary"), "Tidy{Enter}");
    await waitFor(() => expect(fake.submittedBodies).toHaveLength(1), WAIT);
    expect(fake.submittedBodies[0]?.viewing).toEqual({ path: "notes.md" });
  });
});

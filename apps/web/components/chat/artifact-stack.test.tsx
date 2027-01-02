// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { composer, openApp } from "./testing";

/**
 * KOBE-1225: up to three files and artifacts show as badges; four or more are one stack with the
 * count, whose popup lists them (hover, click, keyboard, touch) and opens them as a badge does.
 */
let fake: FakeKaiju;
const enc = (s: string) => new TextEncoder().encode(s);
const ROW = "Artifacts and files in this conversation";

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const entry = (path: string, minute: number) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "file",
  size_bytes: 8,
  mtime: new Date(Date.UTC(2026, 9, 22, 10, minute)).toISOString(),
  source: "synced",
  owner: "sandbox",
  area: "workspace",
});

/** A conversation with an artifact (the fake's own time) and these files, oldest first. */
function thread(paths: readonly string[], artifact = true) {
  const t = fake.addThread("Research");
  const u = fake.addEntry(t, null, { role: "user", content: "research it" });
  fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
  if (artifact) {
    fake.addArtifact(t, { kind: "markdown", title: "Summary", versions: ["# Summary text"] });
  }
  for (const p of paths) fake.workspaceFiles.set(p, enc(`# ${p}\n`));
  fake.threadFiles.set(
    t,
    paths.map((p, i) => entry(p, i)),
  );
  return t;
}

const FOUR = ["a/overview.md", "b/overview.md", "projects/research/overview.md", "notes.md"];
const stack = (name: string | RegExp = /^\d+ files/) => screen.findByRole("button", { name });
const popup = () => screen.queryByRole("dialog", { name: ROW });
const rowNames = () =>
  within(must(popup()))
    .getAllByRole("button")
    .map((b) => b.getAttribute("aria-label"));
/** Long enough for the hover's open and close delays. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 400)));

describe("the stack of a conversation's files (KOBE-1225)", () => {
  it("shows badges for three, and one stack with the count for four (ac-1)", async () => {
    const view = openApp(fake, thread(["x.md", "y.md"]));
    const row = await screen.findByRole("navigation", { name: ROW });
    await waitFor(() => expect(within(row).getAllByRole("button")).toHaveLength(3));
    expect(within(row).getByRole("button", { name: "Open file x.md" })).toBeTruthy();
    view.unmount();

    openApp(fake, thread(["x.md", "y.md", "z.md"]));
    await stack("4 files and artifacts");
    const nav = screen.getByRole("navigation", { name: ROW });
    expect(within(nav).getAllByRole("button")).toHaveLength(1);
    expect(nav.className).not.toContain("flex-wrap");
  });

  it("opens on hover without taking the focus, stays while the pointer is in it, closes after (ac-2)", async () => {
    openApp(fake, thread(FOUR, false));
    const trigger = await stack("4 files");
    const input = await composer();
    input.focus();
    fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
    const list = await screen.findByRole("dialog", { name: ROW });
    expect(document.activeElement).toBe(input);
    fireEvent.pointerLeave(trigger, { pointerType: "mouse" });
    fireEvent.pointerEnter(list, { pointerType: "mouse" });
    await settle();
    expect(popup()).not.toBeNull();
    fireEvent.pointerLeave(list, { pointerType: "mouse" });
    await waitFor(() => expect(popup()).toBeNull());
    await settle();
    expect(document.activeElement).toBe(input);
  });

  it("does not open when the pointer only passes over it", async () => {
    openApp(fake, thread(FOUR, false));
    const trigger = await stack();
    fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
    fireEvent.pointerLeave(trigger, { pointerType: "mouse" });
    await settle();
    expect(popup()).toBeNull();
  });

  it("a click on a hovered stack keeps it open; a second one closes it", async () => {
    openApp(fake, thread(FOUR, false));
    const trigger = await stack();
    fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
    await screen.findByRole("dialog", { name: ROW });
    fireEvent.click(trigger);
    fireEvent.pointerLeave(trigger, { pointerType: "mouse" });
    await settle();
    expect(popup()).not.toBeNull();
    fireEvent.click(trigger);
    await waitFor(() => expect(popup()).toBeNull());
  });

  it("opens by touch with a tap, not by the finger's passing pointer (ac-3)", async () => {
    openApp(fake, thread(FOUR, false));
    const trigger = await stack();
    fireEvent.pointerEnter(trigger, { pointerType: "touch" });
    await settle();
    expect(popup()).toBeNull();
    fireEvent.click(trigger);
    fireEvent.pointerLeave(trigger, { pointerType: "touch" });
    await settle();
    expect(popup()).not.toBeNull();
  });

  it("lists newest first with each file's folder, and opens one in the rail (ac-2, ac-4)", async () => {
    openApp(fake, thread(FOUR));
    const user = userEvent.setup();
    const trigger = await stack("5 files and artifacts");
    await user.click(trigger);
    expect(rowNames().filter((n) => n !== "Open artifact Summary")).toEqual([
      "Open file notes.md",
      "Open file projects/research/overview.md",
      "Open file b/overview.md",
      "Open file a/overview.md",
    ]);
    const row = (name: string) => within(must(popup())).getByRole("button", { name });
    expect(row("Open file projects/research/overview.md").textContent).toBe("overview.mdresearch");
    expect(row("Open file a/overview.md").textContent).toBe("overview.mdMy files / a");

    await user.click(row("Open file b/overview.md"));
    expect(await screen.findByRole("toolbar", { name: "overview.md view" })).toBeTruthy();
    await waitFor(() => expect(popup()).toBeNull());

    // The open one is marked, for the eye and for screen readers.
    await user.click(trigger);
    expect(row("Open file b/overview.md").getAttribute("aria-current")).toBe("true");
    expect(row("Open file b/overview.md").textContent).toContain("Open");
    expect(row("Open file a/overview.md").getAttribute("aria-current")).toBeNull();
    await user.click(row("Open artifact Summary"));
    expect(await screen.findByRole("heading", { name: "Summary text" })).toBeTruthy();
  });

  it("works by keyboard: Enter, arrows, Home and End; Escape returns to the stack (ac-3)", async () => {
    openApp(fake, thread(FOUR, false));
    const user = userEvent.setup();
    const trigger = await stack();
    act(() => trigger.focus());
    await user.keyboard("{Enter}");
    const focused = () => document.activeElement?.getAttribute("aria-label");
    await waitFor(() => expect(focused()).toBe("Open file notes.md"));
    await user.keyboard("{ArrowDown}");
    expect(focused()).toBe("Open file projects/research/overview.md");
    await user.keyboard("{End}");
    expect(focused()).toBe("Open file a/overview.md");
    await user.keyboard("{ArrowDown}");
    expect(focused()).toBe("Open file a/overview.md");
    await user.keyboard("{Home}");
    expect(focused()).toBe("Open file notes.md");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(popup()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("closing the opened file returns the focus to the stack", async () => {
    openApp(fake, thread(FOUR));
    const user = userEvent.setup();
    const trigger = await stack();
    await user.click(trigger);
    await user.click(within(must(popup())).getByRole("button", { name: "Open artifact Summary" }));
    await screen.findByRole("heading", { name: "Summary text" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("fifty files scroll inside the popup (ac-4)", async () => {
    openApp(
      fake,
      thread(
        Array.from({ length: 50 }, (_, i) => `topic-${i}/overview.md`),
        false,
      ),
    );
    await userEvent.setup().click(await stack("50 files"));
    expect(rowNames()).toHaveLength(50);
    const list = must(must(popup()).querySelector("ul"));
    expect(list.className).toContain("overflow-y-auto");
    expect(must(popup()).className).toContain("--radix-popover-content-available-height");
  });

  it("counts up in place while the agent works, the open popup included (ac-5)", async () => {
    const t = thread(FOUR, false);
    openApp(fake, t);
    const user = userEvent.setup();
    const trigger = await stack("4 files");
    await user.type(await composer(), "more{Enter}");
    await waitFor(() => expect(fake.activeRun(t)).toBeDefined());
    const run = must(fake.activeRun(t)).run_id;
    await user.click(trigger);
    fake.threadFiles.set(
      t,
      [...FOUR, "new.md"].map((p, i) => entry(p, i)),
    );
    act(() => fake.agent.toolCall(run, "w1", "write", { path: "/workspace/new.md" }));
    act(() => fake.agent.toolResult(run, "w1", "write", "ok"));
    await waitFor(() => expect(trigger.textContent).toBe("5 files"), { timeout: 4_000 });
    expect(rowNames()[0]).toBe("Open file new.md");
    expect(trigger.isConnected).toBe(true);
  });
});

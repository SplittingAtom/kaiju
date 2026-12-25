// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { PREFERENCES_PATH } from "../../lib/shell/preferences";
import { must } from "../../lib/testing/must";
import { openApp, pressModShift } from "../chat/testing";

/** KOBE-202 (CE8): the member's layout, loaded at shell start and saved per user. */
let fake: FakeKaiju;
/** The grid's columns as laid out: 1,000 px right of the rail, shared by the column and the chat. */
let space = { artifact: 0, conversation: 1000 };

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
  space = { artifact: 0, conversation: 1000 };
  const real = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const region = this.getAttribute("data-shell-region");
    if (region !== "artifact" && region !== "conversation") return real.call(this);
    const width = space[region];
    return {
      left: 0,
      top: 0,
      x: 0,
      y: 0,
      width,
      height: 800,
      right: width,
      bottom: 800,
    } as DOMRect;
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const rail = () => screen.getByRole("complementary", { name: "Workspace Rail" });
/** The rail as a drawer is a dialog (KOBE-201). */
const railAside = () =>
  must(document.querySelector<HTMLElement>('aside[aria-label="Workspace Rail"]'));
/** The Files toggle on the rail's top line, shown or not (the threads are a panel, KOBE-453). */
const filesToggle = () =>
  must(document.querySelector<HTMLElement>('[data-rail-header] [data-command="rail-files"]'));
const filesShown = () => filesToggle().getAttribute("aria-pressed");
const puts = () => fake.requests.filter((r) => r.method === "PUT" && r.path === PREFERENCES_PATH);
const loads = () => fake.requests.filter((r) => r.method === "GET" && r.path === PREFERENCES_PATH);
const gridWidth = () =>
  must(
    document.querySelector<HTMLElement>('[data-shell-region="artifact"]')?.parentElement,
  ).style.getPropertyValue("--kaiju-canvas-width");

async function openShell() {
  const before = loads().length;
  openApp(fake);
  await screen.findByRole("complementary", { name: "Workspace Rail" });
  await waitFor(() => expect(loads()).toHaveLength(before + 1));
}

function narrowScreen() {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) => ({ matches: query.includes("max-width"), media: query }) as MediaQueryList,
  );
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
}

describe("loading (ac-1)", () => {
  it("applies what the member saved, loaded once at shell start", async () => {
    fake.preferences = { rail_collapsed: true };
    await openShell();
    await waitFor(() => expect(rail().hasAttribute("data-collapsed")).toBe(true));
    expect(loads()).toHaveLength(1);
  });

  it("follows the member to another browser: saved here, applied there", async () => {
    await openShell();
    const user = userEvent.setup();
    await user.click(within(rail()).getByRole("button", { name: "Collapse the Workspace Rail" }));
    await waitFor(() => expect(puts()).toHaveLength(1), { timeout: 3000 });
    expect(puts()[0]?.body).toEqual({ rail_collapsed: true });
    cleanup();

    // Another browser, same member: the server is the only thing the two share.
    sessionStorage.clear();
    localStorage.clear();
    await openShell();
    await waitFor(() => expect(rail().hasAttribute("data-collapsed")).toBe(true));
  });

  it("applies a stored artifact width that fits this window", async () => {
    fake.preferences = { artifact_width: 600 }; // 600 + the conversation's 400 = 1,000
    await openArtifact();
    await waitFor(() => expect(gridWidth()).toBe("600px"));
  });
});

const resizeHandle = () =>
  screen.getByRole("separator", { name: "Resize the canvas and the conversation" });

describe("saving", () => {
  it("saves the artifact width the member resized to, debounced into one PUT", async () => {
    await openArtifact();
    space = { artifact: 500, conversation: 500 };
    resizeHandle().focus();
    await userEvent.setup().keyboard("{ArrowRight}{ArrowRight}");
    expect(gridWidth()).toBe("524px"); // measured at 500 px each press (mocked)
    await waitFor(() => expect(puts()).toHaveLength(1), { timeout: 3000 });
    expect(puts()[0]?.body).toEqual({ artifact_width: 524 });
    expect(fake.preferences).toEqual({ artifact_width: 524 });
  });

  it("doesn't save a width chosen where both floors don't fit (it would not fit elsewhere)", async () => {
    await openArtifact();
    space = { artifact: 360, conversation: 300 };
    resizeHandle().focus();
    await userEvent.setup().keyboard("{ArrowRight}");
    // The column yields to the conversation's 400 px (KOBE-554): 660 − 400.
    expect(gridWidth()).toBe("260px");
    await new Promise((r) => setTimeout(r, 900));
    expect(puts()).toHaveLength(0);
  });

  it("sends a queued change at once when the page is left", async () => {
    await openShell();
    await userEvent.setup().click(filesToggle());
    expect(puts()).toHaveLength(0); // still in the debounce
    window.dispatchEvent(new Event("pagehide"));
    await waitFor(() => expect(puts()).toHaveLength(1), { timeout: 300 });
    expect(puts()[0]?.body).toEqual({ rail_panels: "threads" });
  });

  it("saves the rail's own toggles, but not an expansion Show the files asked for", async () => {
    await openShell();
    const user = userEvent.setup();
    await user.click(within(rail()).getByRole("button", { name: "Collapse the Workspace Rail" }));
    await waitFor(() => expect(puts()).toHaveLength(1), { timeout: 3000 });
    expect(puts()[0]?.body).toEqual({ rail_collapsed: true });
    // Mod+Shift+F (the bar's Files before KOBE-418) expands the rail for this page only.
    pressModShift("F");
    await waitFor(() => expect(rail().hasAttribute("data-collapsed")).toBe(false));
    await new Promise((r) => setTimeout(r, 900));
    expect(puts()).toHaveLength(1);
    // The collapsed rail's own icons are the member's way to expand it: saved.
    await user.click(within(rail()).getByRole("button", { name: "Collapse the Workspace Rail" }));
    await user.click(within(rail()).getByRole("button", { name: "Show My Files" }));
    await waitFor(() => expect(puts()).toHaveLength(2), { timeout: 3000 });
    expect(puts()[1]?.body).toEqual({ rail_collapsed: false });
  });

  it("expands the collapsed rail from the icon at its top, and saves it", async () => {
    const user = userEvent.setup();
    fake.preferences = { rail_collapsed: true };
    await openShell();
    await waitFor(() => expect(rail().hasAttribute("data-collapsed")).toBe(true));
    const expand = within(rail()).getByRole("button", { name: "Expand the Workspace Rail" });
    // First in the strip, above the team's initials and the icons.
    const strip = within(rail())
      .getAllByRole("button")
      .filter((b) => !b.closest("[hidden]"));
    expect(strip[0]).toBe(expand);
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    await user.click(expand);
    await waitFor(() => expect(rail().hasAttribute("data-collapsed")).toBe(false));
    await waitFor(() => expect(puts()).toHaveLength(1), { timeout: 3000 });
    expect(puts()[0]?.body).toEqual({ rail_collapsed: false });
  });
});

describe("values that no longer fit (ac-3)", () => {
  it("ignores a width the window can't hold: the default applies", async () => {
    fake.preferences = { artifact_width: 700 };
    await openArtifact();
    await waitFor(() => expect(loads()).toHaveLength(1));
    expect(gridWidth()).toBe(""); // half the space (CSS default)
  });

  it("keeps the rail collapsed on a narrow screen, and doesn't save its drawer", async () => {
    narrowScreen();
    fake.preferences = { rail_collapsed: false };
    await openShell();
    await waitFor(() => expect(rail().hasAttribute("data-collapsed")).toBe(true));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Show the Workspace Rail" }));
    await waitFor(() => expect(railAside().hasAttribute("data-drawer")).toBe(true));
    await new Promise((r) => setTimeout(r, 900));
    expect(puts()).toHaveLength(0);
  });

  it("keeps the defaults when loading fails, logs it and still works", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fake.failNext.set(
      `GET ${PREFERENCES_PATH}`,
      Response.json({ code: "server_error" }, { status: 500 }),
    );
    await openShell();
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(filesShown()).toBe("true");
    expect(rail().hasAttribute("data-collapsed")).toBe(false);
  });
});

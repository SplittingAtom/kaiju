// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { SMART_STARTERS_HEADING, SMART_STARTERS_HINT } from "./smart-starter-chips";
import { composer, openApp } from "./testing";

/**
 * KOBE-895 (Smart Starters SS-C): the server's chips show under the agent's starters on the
 * welcome screen, under their own heading; a chip fills the composer and moves the focus there,
 * never sends; nothing shows when the list is empty or the request fails.
 */
let fake: FakeKaiju;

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

const chip = (n: number, label: string, prompt: string, kind = "request") => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  kind,
  label,
  prompt,
});

const section = () => screen.queryByRole("region", { name: SMART_STARTERS_HEADING });

const sentMessages = () =>
  fake.requests.filter(
    (r) => r.method === "POST" && /\/v1\/threads\/[^/]+\/messages$/.test(r.path),
  );

describe("Smart Starter chips on the welcome screen (ac-1, ac-3)", () => {
  it("lists the chips under their heading beside the agent's starters", async () => {
    fake.runnableAgents.push({
      id: "00000000-0000-4000-8000-0000000000aa",
      scope: "gallery",
      galleryKey: "kaiju",
      default: true,
      name: "Kaiju",
      model: null,
      starters: ["Summarise my workspace"],
    });
    fake.smartStarterChips = [
      chip(1, "Summarise last week's sales", "Summarise last week's sales by region."),
      chip(2, "Ask about Plan", "Help me with the Plan project: ", "project"),
    ];
    openApp(fake);
    expect(await screen.findByRole("group", { name: "Conversation starters" })).toBeTruthy();
    const region = await waitFor(() => {
      const r = section();
      expect(r).not.toBeNull();
      return r as HTMLElement;
    });
    const list = within(region).getByRole("list", { name: SMART_STARTERS_HEADING });
    const buttons = within(list).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Summarise last week's sales",
      "Ask about Plan",
    ]);
    // Screen readers hear what a chip does.
    expect(buttons[0]?.getAttribute("aria-describedby")).toBeTruthy();
    expect(
      document.getElementById(buttons[0]?.getAttribute("aria-describedby") ?? "")?.textContent,
    ).toBe(SMART_STARTERS_HINT);
  });

  it("a chip fills the composer and takes the focus there; nothing is sent", async () => {
    fake.smartStarterChips = [
      chip(1, "Summarise last week's sales", "Summarise last week's sales by region."),
    ];
    openApp(fake);
    const input = await composer();
    const button = await screen.findByRole("button", { name: "Summarise last week's sales" });
    // Keyboard: Tab to the chip, then Enter.
    button.focus();
    await userEvent.setup().keyboard("{Enter}");
    await waitFor(() => expect(input.value).toBe("Summarise last week's sales by region."));
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(sentMessages()).toEqual([]);
    expect(fake.threads.size).toBe(0);
    // The chips step aside while the composer holds text.
    await waitFor(() => expect(section()).toBeNull());
  });

  it("shows nothing when there are no chips or the request fails", async () => {
    fake.smartStarterChips = [];
    const first = openApp(fake);
    await composer();
    await waitFor(() =>
      expect(fake.requests.some((r) => r.path === "/v1/team/smart-starters/chips")).toBe(true),
    );
    expect(section()).toBeNull();
    expect(screen.queryByText(SMART_STARTERS_HEADING)).toBeNull();
    first.unmount();

    fake.smartStarterChips = null;
    openApp(fake);
    await composer();
    expect(await screen.findByRole("button", { name: /Analyse a spreadsheet/ })).toBeTruthy();
    expect(section()).toBeNull();
  });
});

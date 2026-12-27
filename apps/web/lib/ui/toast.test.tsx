// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KaijuToaster } from "../../components/shell/kaiju-toaster";
import { must } from "../testing/must";
import { durationFor, toast, TOAST_MS } from "./toast";

/**
 * KOBE-1115: the wrapper's defaults (TS-3), dedupe and stacking (TS-4), the actions (TS-5), and
 * accessibility: one polite region, hover and focus hold a toast, Escape closes it (ac-3).
 */
/** In steps, so timers that React effects start in between (sonner's removal) run too. */
async function advance(ms: number) {
  for (let left = ms; left > 0; left -= 100) {
    await act(async () => void vi.advanceTimersByTime(Math.min(100, left)));
  }
}
const cards = () => [...document.querySelectorAll<HTMLElement>("[data-kaiju-toast]")];
const titled = (text: string) => cards().filter((c) => c.textContent?.includes(text));

function matchMotion(reduced: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduced && query.includes("reduce"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  // Sonner closes a dismissed toast on the next animation frame.
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
  matchMotion(false);
  render(<KaijuToaster />);
});

afterEach(async () => {
  toast.dismiss();
  await advance(1_000);
  cleanup();
  vi.useRealTimers();
});

describe("durations (TS-3)", () => {
  it("plain 4 s, with an action 8 s, errors until closed, an explicit duration wins", () => {
    expect(durationFor("success")).toBe(TOAST_MS.plain);
    expect(durationFor("info", { action: { label: "Undo", onClick: () => {} } })).toBe(8_000);
    expect(durationFor("error")).toBe(Infinity);
    expect(durationFor("info", { duration: 30_000 })).toBe(30_000);
  });

  it("a confirmation is shown, then gone after 4 s", async () => {
    toast.success("Copied.");
    await advance(50);
    expect(titled("Copied.")).toHaveLength(1);
    await advance(3_900);
    expect(titled("Copied.")).toHaveLength(1);
    await advance(600);
    expect(titled("Copied.")).toHaveLength(0);
  });

  it("an error stays until it is closed", async () => {
    toast.error("The pass failed.");
    await advance(60_000);
    expect(titled("The pass failed.")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await advance(500);
    expect(titled("The pass failed.")).toHaveLength(0);
  });

  it("a fade is set after the visible time, and none under reduced motion", async () => {
    toast.info("New memory discovered", { id: "m", duration: 30_000, fadeMs: 5_000 });
    await advance(50);
    const card = titled("New memory discovered")[0];
    expect(card?.hasAttribute("data-kaiju-toast-fading")).toBe(true);
    expect(card?.style.getPropertyValue("--kaiju-toast-visible")).toBe("30000ms");
    await advance(34_000);
    expect(titled("New memory discovered")).toHaveLength(1);
    await advance(1_500);
    expect(titled("New memory discovered")).toHaveLength(0);

    matchMotion(true);
    toast.info("Reduced", { id: "r", duration: 30_000, fadeMs: 5_000 });
    await advance(50);
    expect(titled("Reduced")[0]?.hasAttribute("data-kaiju-toast-fading")).toBe(false);
    await advance(30_500);
    expect(titled("Reduced")).toHaveLength(0);
  });
});

describe("pausing and closing (WCAG 2.2.1)", () => {
  it("hover holds a toast without its fade; leaving gives it its full time again", async () => {
    toast.info("Held", { id: "h", duration: 4_000, fadeMs: 1_000 });
    await advance(50);
    fireEvent.mouseEnter(must(titled("Held")[0]));
    await advance(50);
    expect(titled("Held")[0]?.hasAttribute("data-kaiju-toast-fading")).toBe(false);
    await advance(20_000);
    expect(titled("Held")).toHaveLength(1);
    fireEvent.mouseLeave(must(titled("Held")[0]));
    await advance(4_500);
    expect(titled("Held")).toHaveLength(1);
    await advance(1_000);
    expect(titled("Held")).toHaveLength(0);
  });

  it("keyboard focus holds a toast; Escape closes it and the focus goes back", async () => {
    const before = document.createElement("button");
    before.textContent = "before";
    document.body.append(before);
    before.focus();
    toast.success("Saved.", { id: "s", action: { label: "Undo", onClick: () => {} } });
    await advance(50);
    const undo = screen.getByRole("button", { name: "Undo" });
    act(() => undo.focus());
    await advance(30_000);
    expect(titled("Saved.")).toHaveLength(1);
    fireEvent.keyDown(undo, { key: "Escape" });
    await advance(500);
    expect(titled("Saved.")).toHaveLength(0);
    expect(document.activeElement).toBe(before);
    before.remove();
  });

  it("an action runs once and closes its toast", async () => {
    const undo = vi.fn();
    toast.success("Moved to Trash.", { action: { label: "Undo", onClick: undo } });
    await advance(50);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await advance(500);
    expect(undo).toHaveBeenCalledTimes(1);
    expect(titled("Moved to Trash.")).toHaveLength(0);
  });
});

describe("stacking and announcing (TS-4, ac-3)", () => {
  it("the same id replaces the toast instead of stacking", async () => {
    toast.info("First", { id: "same" });
    toast.info("Second", { id: "same" });
    await advance(50);
    expect(titled("First")).toHaveLength(0);
    expect(titled("Second")).toHaveLength(1);
  });

  it("shows three at a time, the rest wait", async () => {
    for (const n of [1, 2, 3, 4]) toast.info(`Toast ${n}`);
    await advance(50);
    const items = [...document.querySelectorAll("[data-sonner-toast]")];
    expect(items.filter((i) => i.getAttribute("data-visible") === "true")).toHaveLength(3);
  });

  it("one polite region holds the toasts; a card is never a live region of its own", async () => {
    toast.success("Copied.");
    await advance(50);
    const regions = [...document.querySelectorAll("[aria-live], [role=status], [role=alert]")];
    expect(regions).toHaveLength(1);
    expect(regions[0]?.getAttribute("aria-live")).toBe("polite");
    expect(regions[0]?.textContent).toContain("Copied.");
  });

  it("names its region Toasts, apart from the Notifications panel (KOBE-1151)", async () => {
    toast.success("Copied.");
    await advance(50);
    const region = must(document.querySelector("section[aria-label]"));
    expect(region.getAttribute("aria-label")).toMatch(/^Toasts\b/);
    expect(region.getAttribute("aria-label")).not.toMatch(/notifications/i);
  });

  it("onClose runs when the toast is gone", async () => {
    const closed = vi.fn();
    toast.success("Bye", { onClose: closed });
    await advance(5_000);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

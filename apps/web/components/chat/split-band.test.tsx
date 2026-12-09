// @vitest-environment happy-dom
import { act, cleanup, createEvent, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THREAD_DRAG_TYPE } from "../../lib/chat/organize";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { openApp, openThreads } from "./testing";
import { resetComposerFocusForTests } from "./use-composer-focus";

/**
 * KOBE-940 ac-1: the drop band over the Threads panel's margin follows the column when it moves
 * or resizes during a drag, covers only the margin outside the panel, and never outlives the drag.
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
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const band = () => document.querySelector<HTMLElement>("[data-kaiju-split-band]");
const column = () => must(document.getElementById("kaiju-chat-main"));
const panel = () => must(document.querySelector<HTMLElement>("[data-kaiju-panel='threads']"));

function dragStart() {
  const event = createEvent.dragStart(document, {
    dataTransfer: { types: [THREAD_DRAG_TYPE], getData: () => "", dropEffect: "none" },
  });
  fireEvent(document, event);
}

/** The column and the panel at these places (left, top, width, height). */
function at(col: DOMRect, box: DOMRect) {
  vi.spyOn(column(), "getBoundingClientRect").mockReturnValue(col);
  vi.spyOn(panel(), "getBoundingClientRect").mockReturnValue(box);
}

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

async function ready(width = 1000) {
  windowWidth(width);
  const a = fake.addThread("Quarterly report");
  fake.addEntry(a, null, { role: "user", content: "hello from the report" });
  openApp(fake, a);
  await screen.findByText("hello from the report", undefined, WAIT);
  await openThreads();
}

describe("the drop band over the Threads panel (KOBE-940 ac-1)", { timeout: 30_000 }, () => {
  it("covers only the column's lower margin outside the panel, not the panel's bottom", async () => {
    await ready();
    // A 1,000 px high window: the panel ends 50 px above the column's lower edge.
    at(new DOMRect(300, 0, 900, 1000), new DOMRect(60, 50, 1080, 900));
    act(() => dragStart());
    const shown = must(band());
    expect(shown.style.top).toBe("950px");
    expect(shown.style.height).toBe("50px");
    expect(shown.style.left).toBe("300px");
    expect(shown.style.width).toBe("900px");
  });

  it("is at least 40 px deep where the panel leaves no margin", async () => {
    await ready();
    at(new DOMRect(0, 0, 800, 700), new DOMRect(0, 0, 800, 700));
    act(() => dragStart());
    const shown = must(band());
    expect(shown.style.top).toBe("660px");
    expect(shown.style.height).toBe("40px");
  });

  it("follows the column when it resizes during the drag", async () => {
    await ready();
    at(new DOMRect(300, 0, 900, 1000), new DOMRect(60, 50, 1080, 900));
    act(() => dragStart());
    expect(must(band()).style.width).toBe("900px");
    // The artifact column opens beside it mid-drag: the column narrows.
    at(new DOMRect(300, 0, 500, 1000), new DOMRect(60, 50, 1080, 900));
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    await waitFor(() => expect(must(band()).style.width).toBe("500px"));
    // A drag moving over the page measures again too (a move without a resize).
    at(new DOMRect(200, 0, 500, 1000), new DOMRect(60, 50, 1080, 900));
    act(() => {
      document.dispatchEvent(new Event("dragover", { bubbles: true }));
    });
    await waitFor(() => expect(must(band()).style.left).toBe("200px"));
  });

  it("goes once the drag is over, even when the browser loses its dragend", async () => {
    await ready();
    at(new DOMRect(300, 0, 900, 1000), new DOMRect(60, 50, 1080, 900));
    act(() => dragStart());
    expect(band()).not.toBeNull();
    // No dragend reached the page (the dragged row went away): the next press ends it.
    act(() => {
      document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(band()).toBeNull();
  });

  it("side by side: the column's right margin outside the panel", async () => {
    await ready(1400);
    at(new DOMRect(300, 0, 1100, 1000), new DOMRect(70, 50, 1260, 900));
    act(() => dragStart());
    const shown = must(band());
    expect(shown.style.left).toBe("1330px");
    expect(shown.style.width).toBe("70px");
  });
});

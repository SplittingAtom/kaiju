// @vitest-environment happy-dom
import type { KeyboardEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  composerBindings,
  createKeyDown,
  NO_QUESTION,
  wantsEditLast,
  type KeyDownInput,
} from "./composer-handlers";

// KOBE-822: an open trigger popover (the @ picker, the / menu) owns these keys. assistant-ui marks
// it on the input with aria-haspopup="listbox" + aria-controls (no aria-expanded since 0.15.37).
function textarea(menuOpen: boolean): HTMLTextAreaElement {
  const el = document.createElement("textarea");
  if (menuOpen) {
    el.setAttribute("aria-haspopup", "listbox");
    el.setAttribute("aria-controls", "popover-1");
  }
  return el;
}

function key(el: HTMLTextAreaElement, k: string) {
  const preventDefault = vi.fn();
  const event = {
    key: k,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    currentTarget: el,
    nativeEvent: { isComposing: false, keyCode: 0 },
    preventDefault,
  } as unknown as KeyboardEvent<HTMLTextAreaElement>;
  return { event, preventDefault };
}

function input(over: Partial<KeyDownInput>) {
  const clearContinue = vi.fn();
  const queue = vi.fn();
  const k = {
    rowDrop: { notice: "", clearNotice: vi.fn() },
    state: {},
    controller: { clearContinue },
    session: { mentions: { chips: () => [], removeChip: vi.fn() } },
    draft: "d",
    editLast: undefined,
    appPending: null,
    piRefusal: null,
    running: false,
    steer: vi.fn(),
    queue,
    ...over,
  } as unknown as KeyDownInput;
  return { k, clearContinue, queue };
}

describe("composer keys with a trigger popover open (KOBE-822)", () => {
  it.each([true, false])("Escape drops Continue only while no menu is open (open: %s)", (open) => {
    const { k, clearContinue } = input({ state: { continueFrom: "e1" } as never });
    const { event, preventDefault } = key(textarea(open), "Escape");
    createKeyDown(k)(event);
    expect(clearContinue).toHaveBeenCalledTimes(open ? 0 : 1);
    expect(preventDefault).toHaveBeenCalledTimes(open ? 0 : 1);
  });

  it.each([true, false])(
    "Enter with a refused Pi word is the menu's while open (open: %s)",
    (open) => {
      const { k } = input({ piRefusal: "no" });
      const { event, preventDefault } = key(textarea(open), "Enter");
      createKeyDown(k)(event);
      expect(preventDefault).toHaveBeenCalledTimes(open ? 0 : 1);
    },
  );

  it.each([true, false])(
    "Enter while a run is on picks, not queues, while open (open: %s)",
    (open) => {
      const { k, queue } = input({ running: true });
      const { event, preventDefault } = key(textarea(open), "Enter");
      createKeyDown(k)(event);
      expect(queue).toHaveBeenCalledTimes(open ? 0 : 1);
      expect(preventDefault).toHaveBeenCalledTimes(open ? 0 : 1);
    },
  );

  it.each([true, false])(
    "Up arrow in an empty input edits the last message only while closed (open: %s)",
    (open) => {
      const el = textarea(open);
      el.setSelectionRange(0, 0);
      expect(wantsEditLast(key(el, "ArrowUp").event)).toBe(!open);
    },
  );
});

describe("Go to the agent's question (KOBE-1171, AU-14)", () => {
  const steer = { run: () => {}, unavailable: undefined };
  const state = { running: true, readOnly: false, inTrash: false };
  it("is bound while a question waits, and says why not otherwise", () => {
    const jump = vi.fn();
    const bound = composerBindings(() => {}, steer, state, jump)["go-to-question"];
    expect(bound?.blocker).toBeNull();
    bound?.onSelect?.();
    expect(jump).toHaveBeenCalledOnce();
    expect(composerBindings(() => {}, steer, state)["go-to-question"]?.blocker).toBe(NO_QUESTION);
  });
});

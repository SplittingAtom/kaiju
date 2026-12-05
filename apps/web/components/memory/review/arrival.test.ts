// @vitest-environment happy-dom
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { announcePassCompleted, onPassCompleted } from "./arrival";
import { diffWords } from "./statement-diff";

/** KOBE-396, KOBE-900: a finished pass is announced to whoever listens (the composer's toast). */
const T = "00000000-0000-4000-8000-0000000000aa";
const pass = { threadId: T, passId: "p1", candidates: 3 };

afterEach(cleanup);

describe("arrival of a finished pass", () => {
  it("reaches the listeners until they unsubscribe", () => {
    const on = vi.fn();
    const off = onPassCompleted(on);
    announcePassCompleted(pass);
    off();
    announcePassCompleted({ ...pass, passId: "p2" });
    expect(on).toHaveBeenCalledTimes(1);
    expect(on).toHaveBeenCalledWith(pass);
  });
});

describe("statement diff", () => {
  it("marks removed and added words", () => {
    expect(diffWords("We ship on Mondays", "We ship on Tuesdays")).toEqual([
      { kind: "same", text: "We ship on " },
      { kind: "removed", text: "Mondays" },
      { kind: "added", text: "Tuesdays" },
    ]);
  });
});

describe("To review links", () => {
  it("opens Memories (To review on top) for ?tab=review and ?review=", async () => {
    const { isReviewLink, memoryTabOf } = await import("../../../lib/memory/tabs");
    expect(isReviewLink("?tab=review")).toBe(true);
    expect(memoryTabOf("?tab=review")).toBe("memories");
    expect(isReviewLink("?review=1&thread=x")).toBe(true);
    expect(isReviewLink("?tab=notes")).toBe(false);
    expect(memoryTabOf("?tab=notes")).toBe("notes");
  });
});

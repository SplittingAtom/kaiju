// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { afterPop, secondThreadFromUrl, threadFromUrl, useThreadUrls } from "./use-thread-url";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

afterEach(() => window.history.replaceState(null, "", "/"));

describe("the address of two conversations (SC-9)", () => {
  it("reads ?thread2 beside ?thread; ignores a bad id and the same thread twice", () => {
    window.history.replaceState(null, "", `/?thread=${A}&thread2=${B.toUpperCase()}`);
    expect(threadFromUrl()).toBe(A);
    expect(secondThreadFromUrl()).toBe(B);
    window.history.replaceState(null, "", `/?thread=${A}&thread2=nope`);
    expect(secondThreadFromUrl()).toBeUndefined();
    window.history.replaceState(null, "", `/?thread=${A}&thread2=${A}`);
    expect(secondThreadFromUrl()).toBeUndefined();
    window.history.replaceState(null, "", `/?thread2=${B}`);
    expect(secondThreadFromUrl()).toBe(B);
  });

  it("Back follows the address, but closes the second pane before it changes the first", () => {
    // An ordinary step back: whatever the entry names.
    expect(afterPop({ first: C, second: B }, { first: A, second: B })).toEqual({
      first: A,
      second: B,
      keepFirst: false,
    });
    expect(afterPop({ first: A, second: B }, { first: A, second: undefined })).toEqual({
      first: A,
      second: undefined,
      keepFirst: false,
    });
    // The entry before names another first thread and no second: only the second pane closes.
    expect(afterPop({ first: C, second: B }, { first: A, second: undefined })).toEqual({
      first: C,
      second: undefined,
      keepFirst: true,
    });
    // A new conversation in the second pane (not in the address) closes the same way.
    expect(afterPop({ first: C, second: null }, { first: A, second: undefined })).toEqual({
      first: C,
      second: undefined,
      keepFirst: true,
    });
    // No second pane open: Back changes the first as before.
    expect(afterPop({ first: C, second: undefined }, { first: A, second: undefined })).toEqual({
      first: A,
      second: undefined,
      keepFirst: false,
    });
  });
});

describe("useThreadUrls", () => {
  it("never opens the first pane's thread in the second (one view per thread)", () => {
    window.history.replaceState(null, "", `/?thread=${A}&thread2=${B}`);
    const { result } = renderHook(() => useThreadUrls("team", "/"));
    act(() => result.current.setSecond(A));
    expect(result.current.second).toBe(B);
    expect(window.location.search).toBe(`?thread=${A}&thread2=${B}`);
    act(() => result.current.setSecond(C));
    expect(result.current.second).toBe(C);
    expect(window.location.search).toBe(`?thread=${A}&thread2=${C}`);
  });

  it("closing the first pane moves the second's thread into it, in one history entry (SC-B)", () => {
    window.history.replaceState(null, "", `/?thread=${A}&thread2=${B}`);
    const before = window.history.length;
    const { result } = renderHook(() => useThreadUrls("team", "/"));
    act(() => result.current.closeFirst());
    expect(result.current.first).toBe(B);
    expect(result.current.second).toBeUndefined();
    expect(window.location.search).toBe(`?thread=${B}`);
    expect(window.history.length).toBe(before + 1);
    // A new conversation in the second pane becomes a new conversation in the first.
    act(() => result.current.setSecond(null));
    act(() => result.current.closeFirst());
    expect(result.current.first).toBeUndefined();
    expect(result.current.second).toBeUndefined();
    expect(window.location.search).toBe("");
  });

  it("renders once on mount when the address already matches (no extra render)", () => {
    window.history.replaceState(null, "", `/?thread=${A}`);
    let renders = 0;
    renderHook(() => {
      renders += 1;
      return useThreadUrls("team", "/");
    });
    expect(renders).toBe(1);
  });
});

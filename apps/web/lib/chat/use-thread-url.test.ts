// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { afterPop, secondThreadFromUrl, threadFromUrl } from "./use-thread-url";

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

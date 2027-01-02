// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { forgetLastThread, lastThreadHref, rememberLastThread } from "./last-thread";

/**
 * KOBE-940: the way back to the chat keeps the chat's whole address (a split's `thread2` too),
 * so Close on a panel without the Navigation API returns to both conversations.
 */
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

beforeEach(() => sessionStorage.clear());

describe("lastThreadHref (KOBE-940)", () => {
  it("returns the chat's whole address recorded with the thread", () => {
    rememberLastThread("team-1", A, `?thread=${A}&thread2=${B}`);
    expect(lastThreadHref("team-1")).toBe(`/?thread=${A}&thread2=${B}`);
  });

  it("only the thread when no address was recorded, or it names another thread", () => {
    rememberLastThread("team-1", A);
    expect(lastThreadHref("team-1")).toBe(`/?thread=${A}`);
    rememberLastThread("team-1", A, `?thread=${B}&thread2=${A}`);
    expect(lastThreadHref("team-1")).toBe(`/?thread=${A}`);
  });

  it("never another team's, and nothing once forgotten", () => {
    rememberLastThread("team-1", A, `?thread=${A}&thread2=${B}`);
    expect(lastThreadHref("team-2")).toBe("/");
    forgetLastThread();
    expect(lastThreadHref("team-1")).toBe("/");
  });

  it("the remembered one while the active team is not read yet (KOBE-1214)", () => {
    expect(lastThreadHref(undefined)).toBe("/");
    rememberLastThread("team-1", A);
    expect(lastThreadHref(undefined)).toBe(`/?thread=${A}`);
    expect(lastThreadHref(null)).toBe("/");
  });

  it("reads a value stored before the address was kept", () => {
    sessionStorage.setItem("kaiju.lastThread", JSON.stringify({ teamId: "team-1", threadId: A }));
    expect(lastThreadHref("team-1")).toBe(`/?thread=${A}`);
  });
});

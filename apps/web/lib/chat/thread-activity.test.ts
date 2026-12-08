import { describe, expect, it, vi } from "vitest";
import {
  activityOfSummary,
  nextWithActivity,
  overallOf,
  readActivity,
  stripTitlePrefix,
  ThreadActivityStore,
  threadSignals,
  titlePrefix,
} from "./thread-activity";
import type { ThreadSummary } from "./types";

const summary = (over: Partial<ThreadSummary>): ThreadSummary =>
  ({ threadId: "t", status: "idle", deletedAt: null, ...over }) as ThreadSummary;

describe("thread activity (KOBE-301)", () => {
  it("reads a summary: an approval for the caller wins over a run; Trash is idle", () => {
    expect(activityOfSummary(summary({}))).toBe("idle");
    expect(activityOfSummary(summary({ status: "running" }))).toBe("running");
    expect(activityOfSummary(summary({ status: "running", pendingApproval: true }))).toBe(
      "approval",
    );
    expect(activityOfSummary(summary({ status: "interrupted" }))).toBe("idle");
    expect(
      activityOfSummary(summary({ status: "running", deletedAt: "2026-10-16T10:00:00Z" })),
    ).toBe("idle");
  });

  it("reads `custom.activity` back defensively", () => {
    expect(readActivity({ activity: "approval" })).toBe("approval");
    expect(readActivity({ activity: "bogus" })).toBe("idle");
    expect(readActivity(undefined)).toBe("idle");
  });

  it("titles: an approval anywhere first, then a run; prefixes come off again", () => {
    expect(titlePrefix(["idle", "running"])).toBe("● ");
    expect(titlePrefix(["running", "approval"])).toBe("(!) ");
    expect(titlePrefix(["idle"])).toBe("");
    expect(stripTitlePrefix("● Kaiju")).toBe("Kaiju");
    expect(stripTitlePrefix("(!) Kaiju")).toBe("Kaiju");
    expect(stripTitlePrefix("Kaiju")).toBe("Kaiju");
  });

  it("a teammate's run on a thread shared with the member is not theirs to watch (S1)", () => {
    expect(activityOfSummary(summary({ status: "running", readOnly: true }))).toBe("idle");
  });

  it("the store keeps immutable snapshots and reports a thread let go after a run as stale", () => {
    const store = new ThreadActivityStore();
    const changed = vi.fn();
    const stale = vi.fn();
    store.subscribe(changed);
    store.onStale(stale);
    const first = store.snapshot();
    store.set("a", "idle");
    expect(store.snapshot()).not.toBe(first);
    expect(first.live.size).toBe(0);
    store.set("a", "idle"); // no change, no notification
    expect(changed).toHaveBeenCalledTimes(1);
    store.release("a");
    expect(stale).not.toHaveBeenCalled(); // never ran while held
    store.set("b", "running");
    store.set("b", "idle");
    store.release("b");
    expect(stale).toHaveBeenCalledWith("b");
    expect(store.get("b")).toBeUndefined(); // nothing polled yet: the list decides
  });

  it("held threads win over the server's answer; unlisted threads are idle once it answered", () => {
    const store = new ThreadActivityStore();
    store.setPolled(new Map([["a", "approval"]]));
    expect(store.get("a")).toBe("approval");
    expect(store.get("z")).toBe("idle");
    store.set("a", "running");
    expect(store.get("a")).toBe("running");
    const before = store.snapshot();
    store.setPolled(new Map([["a", "approval"]])); // same answer: no new snapshot
    expect(store.snapshot()).toBe(before);
  });
});

describe("new activity (KOBE-453)", () => {
  it("a thread that ran off screen and is idle again is unread until it is on screen", () => {
    const store = new ThreadActivityStore();
    store.setOnScreen("b");
    store.setPolled(new Map([["a", "running"]]));
    expect(store.snapshot().unread.size).toBe(0);
    store.setPolled(new Map());
    expect([...store.snapshot().unread]).toEqual(["a"]);
    store.setOnScreen("a");
    expect(store.snapshot().unread.size).toBe(0);
  });

  it("the thread on screen never becomes unread; an approval that went counts too", () => {
    const store = new ThreadActivityStore();
    store.setOnScreen("a");
    store.set("a", "running");
    store.set("a", "idle");
    expect(store.snapshot().unread.size).toBe(0);
    store.setOnScreen(null);
    store.setPolled(new Map([["c", "approval"]]));
    store.setPolled(new Map([["c", "idle"]]));
    expect([...store.snapshot().unread]).toEqual(["c"]);
  });

  it("still running elsewhere (released, the poll not in yet) is not unread", () => {
    const store = new ThreadActivityStore();
    store.setPolled(new Map([["a", "running"]]));
    store.set("a", "running");
    store.release("a");
    expect(store.snapshot().unread.size).toBe(0);
  });
});

describe("each thread's signal (KOBE-915)", () => {
  const snap = (
    over: Partial<{
      live: Map<string, "idle" | "running" | "approval">;
      polled: Map<string, "idle" | "running" | "approval"> | null;
      unread: Set<string>;
    }>,
  ) => ({ live: new Map(), polled: null, unread: new Set<string>(), ...over });

  it("gives every thread with activity the signal the Threads button shows", () => {
    const signals = threadSignals(
      snap({
        live: new Map([["held", "approval"]]),
        polled: new Map([
          ["run", "running"],
          ["held", "idle"],
        ]),
        unread: new Set(["done", "run"]),
      }),
      new Map([
        ["quiet", "idle"],
        ["listed", "running"],
        ["done", "idle"],
      ]),
    );
    // A polled answer wins over the list; live over polled; a run wins over unread.
    expect(Object.fromEntries(signals)).toEqual({
      held: "approval",
      run: "running",
      done: "unread",
    });
    expect(overallOf(signals)).toBe("approval");
  });

  it("before the first read, the list decides; unread only once nothing runs", () => {
    const signals = threadSignals(
      snap({ unread: new Set(["gone"]) }),
      new Map([["listed", "running"]]),
    );
    expect(Object.fromEntries(signals)).toEqual({ listed: "running", gone: "unread" });
    expect(overallOf(signals)).toBe("running");
    expect(overallOf(threadSignals(snap({ unread: new Set(["x"]) }), new Map()))).toBe("unread");
    expect(overallOf(new Map())).toBe("idle");
  });

  it("the next thread with activity comes after the one on screen, wrapping round", () => {
    const signals = new Map([
      ["b", "unread"],
      ["d", "running"],
    ] as const);
    const order = ["a", "b", "c", "d"];
    expect(nextWithActivity(order, signals, null)).toBe("b");
    expect(nextWithActivity(order, signals, "b")).toBe("d");
    expect(nextWithActivity(order, signals, "c")).toBe("d");
    expect(nextWithActivity(order, signals, "d")).toBe("b");
    expect(nextWithActivity(order, new Map([["d", "running"]] as const), "d")).toBeNull();
    expect(nextWithActivity(order, new Map(), null)).toBeNull();
  });

  it("the store says which thread is on screen", () => {
    const store = new ThreadActivityStore();
    expect(store.onScreen()).toBeNull();
    store.setOnScreen("a");
    expect(store.onScreen()).toBe("a");
  });

  it("two threads on screen (split conversations SC-A): both seen, never unread", () => {
    const store = new ThreadActivityStore();
    store.setPolled(
      new Map([
        ["a", "running"],
        ["b", "running"],
        ["c", "running"],
      ]),
    );
    store.setOnScreen(["a", "b"]);
    expect(store.onScreen()).toBe("a");
    expect(store.isOnScreen("a")).toBe(true);
    expect(store.isOnScreen("b")).toBe(true);
    expect(store.isOnScreen("c")).toBe(false);
    store.setPolled(new Map());
    expect([...store.snapshot().unread]).toEqual(["c"]);
    store.setOnScreen(["a", "c"]);
    expect(store.snapshot().unread.size).toBe(0);
    store.setOnScreen([null, "b"]);
    expect(store.onScreen()).toBeNull();
    expect(store.isOnScreen("b")).toBe(true);
    store.setOnScreen(null);
    expect(store.isOnScreen("b")).toBe(false);
  });

  it("a collapsed pane or column is on screen but not seen (spec §4.4, KOBE-919)", () => {
    const store = new ThreadActivityStore();
    store.setPolled(
      new Map([
        ["a", "running"],
        ["b", "running"],
      ]),
    );
    store.setOnScreen(["a", "b"], ["b"]);
    expect(store.isOnScreen("b")).toBe(true);
    store.setPolled(new Map());
    expect([...store.snapshot().unread]).toEqual(["b"]);
    // Opened again: seen, so no longer unread.
    store.setOnScreen(["a", "b"]);
    expect(store.snapshot().unread.size).toBe(0);
    // One conversation with the column collapsed (KOBE-913) alike.
    store.setPolled(new Map([["a", "running"]]));
    store.setOnScreen("a", ["a"]);
    store.setPolled(new Map());
    expect([...store.snapshot().unread]).toEqual(["a"]);
    store.setOnScreen("a");
    expect(store.snapshot().unread.size).toBe(0);
  });

  it("next new activity skips both threads on screen (SC-A)", () => {
    const store = new ThreadActivityStore();
    store.setOnScreen(["a", "b"]);
    const signals = new Map([
      ["a", "running"],
      ["b", "unread"],
      ["c", "running"],
    ] as const);
    expect(nextWithActivity(["a", "b", "c"], signals, store.onScreen(), store.onScreenIds())).toBe(
      "c",
    );
    expect(
      nextWithActivity(["a", "b"], new Map([["b", "unread"]] as const), "a", store.onScreenIds()),
    ).toBeNull();
  });

  it("remembers where each polled thread is, also once it has stopped (KOBE-915)", () => {
    const store = new ThreadActivityStore();
    store.setPolled(
      new Map([["a", "running"]]),
      new Map([["a", { folderId: "f", archived: false }]]),
    );
    const first = store.snapshot();
    expect(first.places?.get("a")).toEqual({ folderId: "f", archived: false });
    store.setPolled(
      new Map([["a", "running"]]),
      new Map([["a", { folderId: "f", archived: false }]]),
    );
    expect(store.snapshot()).toBe(first); // the same answer: no new snapshot
    store.setPolled(new Map(), new Map());
    expect(store.snapshot().unread.has("a")).toBe(true);
    expect(store.snapshot().places?.get("a")).toEqual({ folderId: "f", archived: false });
    store.setPolled(
      new Map([["a", "running"]]),
      new Map([["a", { folderId: null, archived: true }]]),
    );
    expect(store.snapshot().places?.get("a")).toEqual({ folderId: null, archived: true });
  });
});

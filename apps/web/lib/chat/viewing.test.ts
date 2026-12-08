import { describe, expect, it, vi } from "vitest";
import { ViewingStore } from "./viewing";

describe("the viewed file (KOBE-463, FE7)", () => {
  it("is the file tab on screen until the member removes the chip, and a new file shows again", () => {
    const store = new ViewingStore();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.current()).toBeUndefined();
    store.show("notes.md");
    expect(store.current()).toBe("notes.md");
    store.dismiss();
    expect(store.current()).toBeUndefined();
    store.show("notes.md"); // still the same file: stays removed
    expect(store.current()).toBeUndefined();
    store.show("data.csv");
    expect(store.current()).toBe("data.csv");
    store.hide("notes.md"); // another tab's leaving does not clear this one
    expect(store.current()).toBe("data.csv");
    store.hide("data.csv");
    expect(store.current()).toBeUndefined();
    expect(listener).toHaveBeenCalled();
  });

  it("a closed tab forgets the removal: opening the file again shows the chip", () => {
    const store = new ViewingStore();
    store.show("notes.md");
    store.dismiss();
    store.closed("notes.md");
    expect(store.current()).toBeUndefined();
    store.show("notes.md");
    expect(store.current()).toBe("notes.md");
    // Only a switch away (not a close) keeps it removed.
    store.dismiss();
    store.hide("notes.md");
    store.show("notes.md");
    expect(store.current()).toBeUndefined();
  });

  it("is sent as `viewing: {path}`, or not at all", () => {
    const store = new ViewingStore();
    expect(store.body()).toBeUndefined();
    store.show("a/b.md");
    expect(store.body()).toEqual({ path: "a/b.md" });
  });

  it("belongs to the panes holding the tab (KOBE-947)", () => {
    const store = new ViewingStore();
    let calls = 0;
    store.subscribe(() => (calls += 1));
    store.show("notes.md", ["thread-a"]);
    expect(store.body("thread-a")).toEqual({ path: "notes.md" });
    expect(store.body("new-draft-2")).toBeUndefined();
    expect(store.current("thread-b")).toBeUndefined();
    // Without an owner (one conversation) it is the file on screen.
    expect(store.current()).toBe("notes.md");
    store.show("notes.md", ["thread-a", "thread-b"]);
    expect(calls).toBe(2);
    expect(store.current("thread-b")).toBe("notes.md");
    store.show("notes.md", ["thread-a", "thread-b"]);
    expect(calls).toBe(2);
  });

  it("a removed chip holds for that pane only (KOBE-947 review)", () => {
    const store = new ViewingStore();
    store.show("notes.md", ["a", "b"]);
    store.dismiss("a");
    expect(store.current("a")).toBeUndefined();
    expect(store.body("b")).toEqual({ path: "notes.md" });
    // Another tab and back: still removed for `a` only.
    store.hide("notes.md");
    store.show("notes.md", ["a", "b"]);
    expect(store.current("a")).toBeUndefined();
    expect(store.current("b")).toBe("notes.md");
    store.closed("notes.md");
    store.show("notes.md", ["a"]);
    expect(store.current("a")).toBe("notes.md");
  });
});

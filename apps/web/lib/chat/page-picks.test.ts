import { describe, expect, it, vi } from "vitest";
import { PAGE_PICKS_MAX, PagePickStore } from "./page-picks";

/** KOBE-880 (HI12): elements picked in a rendered page, as composer chips. */
describe("PagePickStore (ac-3)", () => {
  it("adds a pick to the composer on screen, de-duplicated, and notifies", () => {
    const store = new PagePickStore();
    const seen = vi.fn();
    store.subscribe(seen);
    expect(store.add("<p> in a.html")).toBe(false); // no composer on screen
    const leave = store.attach("t1");
    expect(store.target()).toBe("t1");
    expect(store.add("<p> in a.html")).toBe(true);
    expect(store.add("<p> in a.html")).toBe(true);
    expect(store.forDraft("t1")).toEqual(["<p> in a.html"]);
    expect(seen).toHaveBeenCalled();
    leave();
    expect(store.target()).toBeUndefined();
  });

  it("follows the composer mounted last", () => {
    const store = new PagePickStore();
    const a = store.attach("a");
    const b = store.attach("b");
    expect(store.target()).toBe("b");
    b();
    expect(store.target()).toBe("a");
    a();
  });

  it("caps the chips per draft", () => {
    const store = new PagePickStore();
    store.attach("t");
    for (let i = 0; i < PAGE_PICKS_MAX; i++) expect(store.add(`p${i}`)).toBe(true);
    expect(store.add("one more")).toBe(false);
    expect(store.forDraft("t")).toHaveLength(PAGE_PICKS_MAX);
  });

  it("appends the chips to the message text, and drops only the ones sent", () => {
    const store = new PagePickStore();
    store.attach("t");
    store.add("<h1> in a.html, line 3");
    expect(store.contentFor("t", "make this bigger")).toBe(
      "make this bigger\n\n[Picked in the page: <h1> in a.html, line 3]",
    );
    expect(store.contentFor("t", "")).toBe("[Picked in the page: <h1> in a.html, line 3]");
    expect(store.contentFor("other", "hi")).toBe("hi");
    const sent = store.forDraft("t");
    store.add("<p> in a.html");
    store.removeSent("t", sent);
    expect(store.forDraft("t")).toEqual(["<p> in a.html"]);
    store.remove("t", "<p> in a.html");
    expect(store.forDraft("t")).toEqual([]);
  });

  it("moves a new conversation's chips to its thread", () => {
    const store = new PagePickStore();
    store.attach("new");
    store.add("<p> in a.html");
    store.move("new", "t9");
    expect(store.forDraft("new")).toEqual([]);
    expect(store.forDraft("t9")).toEqual(["<p> in a.html"]);
  });
});

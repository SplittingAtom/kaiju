import { describe, expect, it } from "vitest";
import { notSeen, paneAnnouncement, splitDocumentTitle } from "./split-screen";

const NONE = { primary: false, secondary: false } as const;

describe("which threads on screen are not seen (spec §4.4, KOBE-919)", () => {
  it("one conversation: seen unless the column is collapsed (KOBE-913)", () => {
    const on = { first: "a", second: undefined };
    expect(
      notSeen(on, {
        conversationCollapsed: false,
        panes: NONE,
        switcher: false,
        focused: "primary",
      }),
    ).toEqual([]);
    expect(
      notSeen(on, {
        conversationCollapsed: true,
        panes: NONE,
        switcher: false,
        focused: "primary",
      }),
    ).toEqual(["a"]);
  });

  it("a new conversation has no thread to leave unseen", () => {
    expect(
      notSeen(
        { first: undefined, second: undefined },
        { conversationCollapsed: true, panes: NONE, switcher: false, focused: "primary" },
      ),
    ).toEqual([]);
  });

  it("two panes: a collapsed pane is not seen; both collapsed, neither", () => {
    const on = { first: "a", second: "b" };
    const how = { conversationCollapsed: false, switcher: false, focused: "primary" } as const;
    expect(notSeen(on, { ...how, panes: NONE })).toEqual([]);
    expect(notSeen(on, { ...how, panes: { primary: false, secondary: true } })).toEqual(["b"]);
    expect(notSeen(on, { ...how, panes: { primary: true, secondary: false } })).toEqual(["a"]);
    expect(
      notSeen(on, {
        ...how,
        conversationCollapsed: true,
        panes: { primary: true, secondary: true },
      }),
    ).toEqual(["a", "b"]);
  });

  it("below 820 px only the pane on screen is seen", () => {
    const on = { first: "a", second: "b" };
    const how = { conversationCollapsed: false, panes: NONE, switcher: true } as const;
    expect(notSeen(on, { ...how, focused: "primary" })).toEqual(["b"]);
    expect(notSeen(on, { ...how, focused: "secondary" })).toEqual(["a"]);
    expect(notSeen({ first: "a", second: null }, { ...how, focused: "secondary" })).toEqual(["a"]);
  });
});

describe("the browser tab's title with two panes (ac-2)", () => {
  it("names both conversations, the first pane's first", () => {
    expect(splitDocumentTitle("Report", "Budget")).toBe("Report | Budget");
    expect(splitDocumentTitle("Report", null)).toBe("Report");
    expect(splitDocumentTitle(null, "Budget")).toBe("Budget");
    expect(splitDocumentTitle(null, null)).toBeNull();
  });

  it("cuts each long title so the site name stays in view", () => {
    const long = "A very long conversation title that goes on and on";
    expect(splitDocumentTitle(long, "Budget")).toBe(`${long.slice(0, 39)}… | Budget`);
    expect(splitDocumentTitle(long, null)).toBe(long);
  });
});

describe("announcements name the conversation (ac-1)", () => {
  it("prefixes the title only while two panes are open", () => {
    expect(paneAnnouncement("The run failed.", "Report", true)).toBe("Report: The run failed.");
    expect(paneAnnouncement("The run failed.", "Report", false)).toBe("The run failed.");
    expect(paneAnnouncement("", "Report", true)).toBe("");
  });
});

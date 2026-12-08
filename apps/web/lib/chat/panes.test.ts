import { describe, expect, it } from "vitest";
import { NEW_DRAFT } from "./attachments";
import { newDraftKey, paneForThread } from "./panes";

describe("paneForThread (SC-A)", () => {
  const panes = { first: "a", second: "b" };

  it("a thread already on screen focuses its pane instead of opening twice", () => {
    expect(paneForThread("a", panes, "secondary")).toEqual({ pane: "primary", open: false });
    expect(paneForThread("b", panes, "primary")).toEqual({ pane: "secondary", open: false });
  });

  it("another thread opens in the pane it came from; the first without a second pane", () => {
    expect(paneForThread("c", panes, "secondary")).toEqual({ pane: "secondary", open: true });
    expect(paneForThread("c", panes, "primary")).toEqual({ pane: "primary", open: true });
    const single = { first: "a", second: undefined };
    expect(paneForThread("c", single, "secondary")).toEqual({ pane: "primary", open: true });
    expect(paneForThread("c", { first: "a", second: null }, "secondary")).toEqual({
      pane: "secondary",
      open: true,
    });
  });
});

describe("newDraftKey", () => {
  it("each pane's new conversation has its own draft", () => {
    expect(newDraftKey("primary")).toBe(NEW_DRAFT);
    expect(newDraftKey("secondary")).not.toBe(NEW_DRAFT);
  });
});

import { describe, expect, it } from "vitest";
import { NO_TABS } from "./artifact-tabs";
import { artifactPanes, columnTabs, lastMoved, panesHolding } from "./column-tabs";

const NO_PANES = { primary: false, secondary: false };
const how = (over: Partial<Parameters<typeof artifactPanes>[1]> = {}) => ({
  conversationCollapsed: false,
  panes: NO_PANES,
  switcher: false,
  focused: "primary" as const,
  ...over,
});
const two = { first: "a", second: "b" };

describe("artifactPanes (KOBE-947 ac-2)", () => {
  it("one conversation: the first pane", () => {
    expect(artifactPanes({ first: "a", second: undefined }, how())).toEqual(["primary"]);
    expect(artifactPanes({ first: undefined, second: undefined }, how())).toEqual(["primary"]);
  });

  it("two panes on screen: both, a new conversation's too", () => {
    expect(artifactPanes(two, how())).toEqual(["primary", "secondary"]);
    expect(artifactPanes({ first: "a", second: null }, how())).toEqual(["primary", "secondary"]);
  });

  it("one collapsed: the other only", () => {
    expect(artifactPanes(two, how({ panes: { primary: true, secondary: false } }))).toEqual([
      "secondary",
    ]);
    expect(artifactPanes(two, how({ panes: { primary: false, secondary: true } }))).toEqual([
      "primary",
    ]);
  });

  it("both collapsed or the conversation column collapsed: both", () => {
    expect(artifactPanes(two, how({ panes: { primary: true, secondary: true } }))).toEqual([
      "primary",
      "secondary",
    ]);
    expect(artifactPanes(two, how({ conversationCollapsed: true }))).toEqual([
      "primary",
      "secondary",
    ]);
  });

  it("below 820 px: the pane the switcher shows", () => {
    expect(artifactPanes(two, how({ switcher: true, focused: "secondary" }))).toEqual([
      "secondary",
    ]);
    expect(artifactPanes(two, how({ switcher: true }))).toEqual(["primary"]);
  });
});

describe("columnTabs", () => {
  const sets = {
    primary: { open: ["x", "shared"], active: "x" },
    secondary: { open: ["shared", "y"], active: "y" },
  };

  it("is the union in pane order, active from the last pane moved in", () => {
    expect(columnTabs(sets, ["primary", "secondary"], "secondary")).toEqual({
      open: ["x", "shared", "y"],
      active: "y",
    });
    expect(columnTabs(sets, ["primary", "secondary"], "primary").active).toBe("x");
  });

  it("lists only the shown panes", () => {
    expect(columnTabs(sets, ["secondary"], "primary")).toEqual({
      open: ["shared", "y"],
      active: "y",
    });
    expect(columnTabs({ primary: NO_TABS, secondary: NO_TABS }, ["primary"], "primary")).toBe(
      NO_TABS,
    );
  });

  it("falls back to the other pane's active when the last has none", () => {
    const s = { primary: sets.primary, secondary: NO_TABS };
    expect(columnTabs(s, ["primary", "secondary"], "secondary").active).toBe("x");
  });

  it("panesHolding names the shown panes with the tab", () => {
    expect(panesHolding(sets, ["primary", "secondary"], "shared")).toEqual([
      "primary",
      "secondary",
    ]);
    expect(panesHolding(sets, ["secondary"], "x")).toEqual([]);
  });
});

describe("lastMoved", () => {
  it("follows the pane whose active tab changed", () => {
    const before = { primary: "x", secondary: null };
    expect(lastMoved(before, { primary: "x", secondary: "y" }, "primary")).toBe("secondary");
    expect(lastMoved(before, { primary: "z", secondary: null }, "secondary")).toBe("primary");
    expect(lastMoved(before, before, "secondary")).toBe("secondary");
    expect(lastMoved(before, { primary: null, secondary: null }, "primary")).toBe("primary");
  });
});

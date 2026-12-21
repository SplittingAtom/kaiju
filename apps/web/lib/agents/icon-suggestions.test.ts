import { describe, expect, it } from "vitest";
import { suggestAgentIcons } from "./icon-suggestions";

/** KOBE-1035 (spec 5.14, AB-19): icon suggestions from the agent's words. */
const ICONS = [
  "bot",
  "chart-bar",
  "chart-line",
  "database",
  "dollar-sign",
  "file-text",
  "mail",
  "receipt",
  "table",
  "trending-up",
  "wallet",
  "calculator",
];

describe("icon suggestions", () => {
  it("ranks icons by the agent's words and topics, at most six", () => {
    const got = suggestAgentIcons(ICONS, ["Sales reporter", "Weekly revenue report from the data"]);
    expect(got.length).toBeLessThanOrEqual(6);
    expect(got).toContain("chart-line");
    expect(got).toContain("file-text");
    expect(got).toContain("database");
    expect(got).not.toContain("mail");
  });

  it("names only icons of the set, and none for words it doesn't know", () => {
    expect(suggestAgentIcons(ICONS, ["Zzz qqq"])).toEqual([]);
    expect(suggestAgentIcons(["bot"], ["finance close"])).toEqual([]);
    expect(suggestAgentIcons(ICONS, ["mail triage"])).toEqual(["mail"]);
  });
});

// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import {
  draftIdOfTab,
  isSkillTab,
  onOpenSkillRequest,
  requestOpenSkill,
  skillTabId,
} from "./skill-tabs";

const D = "0B6F1C9E-2D4A-4E7B-9C3F-1A2B3C4D5E6F";

describe("skill tabs (KOBE-963)", () => {
  it("names a draft's tab and reads it back, lowercased", () => {
    expect(skillTabId(D)).toBe(`skill:${D.toLowerCase()}`);
    expect(draftIdOfTab(skillTabId(D))).toBe(D.toLowerCase());
    expect(isSkillTab(skillTabId(D))).toBe(true);
  });

  it("is no other tab's id", () => {
    expect(draftIdOfTab("skill:../x")).toBeNull();
    expect(draftIdOfTab(D)).toBeNull();
    expect(isSkillTab("file:skill:x")).toBe(false);
    expect(isSkillTab("app:tc1")).toBe(false);
  });

  it("carries open requests from anywhere to the column, ignoring bad ones", () => {
    const open = vi.fn();
    const stop = onOpenSkillRequest(open);
    requestOpenSkill(D);
    window.dispatchEvent(new CustomEvent("kaiju:open-skill", { detail: { draftId: "x" } }));
    window.dispatchEvent(new CustomEvent("kaiju:open-skill"));
    stop();
    requestOpenSkill(D);
    expect(open.mock.calls).toEqual([[D.toLowerCase()]]);
  });
});

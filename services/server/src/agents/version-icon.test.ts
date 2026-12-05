import { AGENT_FILE_LIMITS } from "@kaiju/agent-file";
import { describe, expect, it } from "vitest";
import { versionIcon } from "./version-icon.js";

describe("versionIcon (KOBE-901, KOBE-905)", () => {
  it("keeps a non-empty string and drops anything else", () => {
    expect(versionIcon("bot")).toBe("bot");
    expect(versionIcon("")).toBeNull();
    expect(versionIcon("  ")).toBeNull();
    expect(versionIcon(42)).toBeNull();
    expect(versionIcon(undefined)).toBeNull();
  });

  it("clips a stored icon longer than the cap", () => {
    const long = "a".repeat(AGENT_FILE_LIMITS.icon + 500);
    expect(versionIcon(long)).toBe("a".repeat(AGENT_FILE_LIMITS.icon));
  });

  it("never cuts a character in half", () => {
    const icon = versionIcon("😀".repeat(AGENT_FILE_LIMITS.icon));
    expect(icon).toBe("😀".repeat(AGENT_FILE_LIMITS.icon / 2));
  });

  it("never splits a flag (two regional indicators) (KOBE-909)", () => {
    // Each flag is 4 UTF-16 units; one leading letter shifts the cut into the middle of a flag.
    const icon = versionIcon("a" + "🇳🇿".repeat(AGENT_FILE_LIMITS.icon));
    const flags = Math.floor((AGENT_FILE_LIMITS.icon - 1) / 4);
    expect(icon).toBe("a" + "🇳🇿".repeat(flags));
  });

  it("never splits a ZWJ emoji sequence (KOBE-909)", () => {
    const family = "👨‍👩‍👧‍👦"; // 11 UTF-16 units
    const icon = versionIcon(family.repeat(10));
    expect(icon).toBe(family.repeat(Math.floor(AGENT_FILE_LIMITS.icon / family.length)));
  });

  it("returns null when not even the first grapheme fits", () => {
    const zwj = Array.from({ length: 30 }, () => "👩").join("\u200d"); // one grapheme, 89 units
    expect(versionIcon(zwj)).toBeNull();
  });
});

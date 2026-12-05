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
});

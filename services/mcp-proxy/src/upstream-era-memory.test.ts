import { describe, expect, it } from "vitest";
import { LegacyVerdicts, MAX_LEGACY_VERDICTS } from "./upstream-era.js";

describe("LegacyVerdicts (KOBE-1011)", () => {
  it("remembers a legacy verdict until it expires", () => {
    let now = 1_000;
    const verdicts = new LegacyVerdicts(500, () => now);
    verdicts.remember("https://a.example/mcp");
    expect(verdicts.has("https://a.example/mcp")).toBe(true);
    expect(verdicts.has("https://b.example/mcp")).toBe(false);
    now = 1_501;
    expect(verdicts.has("https://a.example/mcp")).toBe(false);
  });

  it("forgets on request, remembers nothing with a zero lifetime", () => {
    const verdicts = new LegacyVerdicts(500);
    verdicts.remember("u");
    verdicts.forget("u");
    expect(verdicts.has("u")).toBe(false);
    const off = new LegacyVerdicts(0);
    off.remember("u");
    expect(off.has("u")).toBe(false);
  });

  it("keeps at most MAX_LEGACY_VERDICTS, forgetting the oldest first", () => {
    const verdicts = new LegacyVerdicts(60_000);
    for (let i = 0; i <= MAX_LEGACY_VERDICTS; i += 1) verdicts.remember(`u${i}`);
    expect(verdicts.has("u0")).toBe(false);
    expect(verdicts.has("u1")).toBe(true);
    expect(verdicts.has(`u${MAX_LEGACY_VERDICTS}`)).toBe(true);
  });
});

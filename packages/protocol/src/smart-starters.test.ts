import { describe, expect, it } from "vitest";
import { SMART_STARTER_CHIPS_MAX, smartStarterChipsSchema } from "./smart-starters.js";

const chip = (n: number) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  kind: "request",
  label: "Summarise last week's sales",
  prompt: "Summarise last week's sales by region.",
});

describe("smartStarterChipsSchema (KOBE-895)", () => {
  it("accepts up to four chips and nothing more", () => {
    const four = Array.from({ length: SMART_STARTER_CHIPS_MAX }, (_, i) => chip(i));
    expect(smartStarterChipsSchema.safeParse({ chips: four }).success).toBe(true);
    expect(smartStarterChipsSchema.safeParse({ chips: [...four, chip(9)] }).success).toBe(false);
    expect(smartStarterChipsSchema.safeParse({ chips: [] }).success).toBe(true);
  });

  it("refuses unknown kinds, empty or over-long text and extra fields", () => {
    for (const bad of [
      { ...chip(1), kind: "file" },
      { ...chip(1), label: "" },
      { ...chip(1), label: "x".repeat(81) },
      { ...chip(1), prompt: "x".repeat(501) },
      { ...chip(1), user_id: chip(2).id },
    ]) {
      expect(smartStarterChipsSchema.safeParse({ chips: [bad] }).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });
});

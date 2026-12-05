import { smartStarterChipSchema } from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
import type { SmartStarterChip } from "@kaiju/protocol";
import { clip, mixChips } from "./chips.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const req = (n: number, pinned = false) => ({
  id: id(n),
  kind: "request" as const,
  label: `r${n}`,
  prompt: `r${n}`,
  pinned,
});
const res = (n: number): SmartStarterChip => ({
  id: id(100 + n),
  kind: "project",
  label: `p${n}`,
  prompt: `p${n}`,
});

describe("mixChips (KOBE-895, SSD4/SSD5)", () => {
  it("puts pinned starters first, then requests and resources in turn, at most 4", () => {
    const out = mixChips([req(1), req(2, true), req(3)], [res(1), res(2), res(3)]);
    expect(out.map((c) => c.label)).toEqual(["r2", "r1", "p1", "r3"]);
    expect(out[0]).not.toHaveProperty("pinned");
  });

  it("fills with whichever kind is left, and caps pinned starters at 4", () => {
    expect(mixChips([], [res(1), res(2)]).map((c) => c.label)).toEqual(["p1", "p2"]);
    expect(mixChips([req(1)], [res(1), res(2), res(3), res(4)]).map((c) => c.label)).toEqual([
      "r1",
      "p1",
      "p2",
      "p3",
    ]);
    const pinned = [1, 2, 3, 4, 5].map((n) => req(n, true));
    expect(mixChips(pinned, [res(1)]).map((c) => c.label)).toEqual(["r1", "r2", "r3", "r4"]);
    expect(mixChips([], [])).toEqual([]);
  });
});

describe("clip", () => {
  it("keeps short text and cuts long text with an ellipsis", () => {
    expect(clip("  Plan  ", 80)).toBe("Plan");
    const cut = clip("x".repeat(100), 80);
    expect(cut.length).toBeLessThanOrEqual(80);
    expect(cut.endsWith("…")).toBe(true);
  });

  it("measures in UTF-16 units like the response schema, never splitting an emoji", () => {
    // 80 code points with emoji are well over 80 UTF-16 units: the schema would refuse them.
    const cut = clip("📊".repeat(80), 80);
    expect(cut.length).toBeLessThanOrEqual(80);
    expect(cut.endsWith("…")).toBe(true);
    expect(cut).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(smartStarterChipSchema.shape.label.safeParse(cut).success).toBe(true);
  });
});

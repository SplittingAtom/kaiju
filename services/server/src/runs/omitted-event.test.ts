import { describe, expect, it } from "vitest";
import { parseEventPayload } from "@kaiju/protocol";
import { markRepeated, omittedItems } from "./omitted-event.js";

const o = (name: string) => ({
  kind: "connector" as const,
  name,
  reason: "not_team_enabled" as const,
});

describe("omittedItems (KOBE-77)", () => {
  it("clamps long names, drops empty ones, and the result is a valid payload", () => {
    const items = omittedItems([o("a".repeat(300)), o(""), o("  "), o("ok")]);
    expect(items?.map((i) => i.name.length)).toEqual([256, 2]);
    expect(items?.[0]?.name.endsWith("…")).toBe(true);
    expect(() => parseEventPayload("context.omitted", { items })).not.toThrow();
  });

  it("is undefined when nothing remains", () => {
    expect(omittedItems([])).toBeUndefined();
    expect(omittedItems([o("")])).toBeUndefined();
  });

  it("caps the item count", () => {
    expect(omittedItems(Array.from({ length: 150 }, (_, i) => o(`c${i}`)))).toHaveLength(100);
  });
});

describe("markRepeated (KOBE-1044)", () => {
  const skill = (name: string, reason: "blocklisted" | "not_approved") => ({
    kind: "skill" as const,
    name,
    reason,
  });

  it("marks only items the previous run left out for the same reason", () => {
    const items = markRepeated(
      [o("same"), skill("changed", "not_approved"), o("fresh"), skill("same", "blocklisted")],
      [o("same"), skill("changed", "blocklisted"), o("gone")],
    );
    expect(items).toEqual([
      { ...o("same"), repeated: true },
      skill("changed", "not_approved"),
      o("fresh"),
      // Same name, other kind: a different item.
      skill("same", "blocklisted"),
    ]);
    expect(() => parseEventPayload("context.omitted", { items })).not.toThrow();
  });

  it("marks nothing for a conversation's first run, or after a run that left it in", () => {
    expect(markRepeated([o("a")], [])).toEqual([o("a")]);
    expect(markRepeated([o("a")], [o("b")])).toEqual([o("a")]);
  });
});

import { describe, expect, it } from "vitest";
import { PendingOpens } from "./pending-opens";

describe("PendingOpens (KOBE-947 review)", () => {
  it("applies at once with a target, holds without one and applies in order on flush", () => {
    const opens = new PendingOpens<string[]>();
    const now: string[] = [];
    opens.run(now, (t) => t.push("a"));
    expect(now).toEqual(["a"]);
    opens.run(null, (t) => t.push("b"));
    opens.run(undefined, (t) => t.push("c"));
    expect(opens.size).toBe(2);
    const later: string[] = [];
    opens.flush(later);
    expect(later).toEqual(["b", "c"]);
    expect(opens.size).toBe(0);
  });

  it("clear drops what was held", () => {
    const opens = new PendingOpens<string[]>();
    opens.run(null, (t) => t.push("x"));
    opens.clear();
    const target: string[] = [];
    opens.flush(target);
    expect(target).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { createParsedSnapshots } from "./parsed-snapshots.js";

const tool = (name: string) => ({
  name,
  pi_name: `mcp__c__${name}`,
  description: "",
  input_schema: { type: "object" },
  sha256: "a".repeat(64),
  status: "pinned",
});

/**
 * KOBE-1153: a run start parsed every team connector's tools snapshot (all its tools through the
 * pinned-tool schema) on every send. Parsed snapshots are kept by connector and the snapshot's own
 * content hash, read in the same statement: a changed snapshot has another hash, so a cached parse
 * is never served for content it was not made from.
 */
describe("parsed tools snapshots (KOBE-1153)", () => {
  it("parses a snapshot once per content hash", () => {
    const cache = createParsedSnapshots(8);
    let parses = 0;
    const raw = () => {
      parses += 1;
      return [tool("a"), { name: "bad" }];
    };
    const first = cache.get("c1", "h1", raw);
    expect(first.map((t) => t.name)).toEqual(["a"]);
    expect(cache.get("c1", "h1", raw)).toBe(first);
    expect(parses).toBe(1);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first[0])).toBe(true);
  });

  it("parses again when the content hash changes", () => {
    const cache = createParsedSnapshots(8);
    expect(cache.get("c1", "h1", () => [tool("a")]).map((t) => t.name)).toEqual(["a"]);
    expect(cache.get("c1", "h2", () => [tool("b")]).map((t) => t.name)).toEqual(["b"]);
    expect(cache.has("c1", "h1")).toBe(false);
  });

  it("keeps at most its bound, dropping the least recently used", () => {
    const cache = createParsedSnapshots(2);
    cache.get("c1", "h", () => [tool("a")]);
    cache.get("c2", "h", () => [tool("b")]);
    cache.get("c1", "h", () => []);
    cache.get("c3", "h", () => [tool("c")]);
    expect(cache.has("c1", "h")).toBe(true);
    expect(cache.has("c2", "h")).toBe(false);
    expect(cache.has("c3", "h")).toBe(true);
  });
});

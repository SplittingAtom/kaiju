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
    const first = cache.parse("c1", "h1", [tool("a"), { name: "bad" }]);
    expect(first.map((t) => t.name)).toEqual(["a"]);
    // Same hash, same content by definition: the held parse is returned, nothing is parsed.
    expect(cache.parse("c1", "h1", [tool("a"), { name: "bad" }])).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first[0])).toBe(true);
  });

  it("parses again when the content hash changes", () => {
    const cache = createParsedSnapshots(8);
    expect(cache.parse("c1", "h1", [tool("a")]).map((t) => t.name)).toEqual(["a"]);
    expect(cache.parse("c1", "h2", [tool("b")]).map((t) => t.name)).toEqual(["b"]);
    expect(cache.has("c1", "h1")).toBe(false);
  });

  it("keeps at most its bound, dropping the least recently used", () => {
    const cache = createParsedSnapshots(2);
    cache.parse("c1", "h", [tool("a")]);
    cache.parse("c2", "h", [tool("b")]);
    cache.parse("c1", "h", []);
    cache.parse("c3", "h", [tool("c")]);
    expect(cache.has("c1", "h")).toBe(true);
    expect(cache.has("c2", "h")).toBe(false);
    expect(cache.has("c3", "h")).toBe(true);
  });

  it("pins what it held: a later eviction or hash change does not touch a taken view", () => {
    const cache = createParsedSnapshots(1);
    const tools = cache.parse("c1", "h1", [tool("a")]);
    const pinned = cache.pinned();
    cache.parse("c2", "h", [tool("b")]); // evicts c1
    cache.parse("c1", "h2", [tool("z")]);
    expect(cache.has("c1", "h1")).toBe(false);
    expect(pinned.get("c1")).toEqual({ sha256: "h1", tools });
  });

  it("keeps a pinned parse again only while nothing newer is held for the connector", () => {
    const cache = createParsedSnapshots(4);
    const old = cache.parse("c1", "h1", [tool("a")]);
    const pinned = cache.pinned().get("c1");
    if (pinned === undefined) throw new Error("not pinned");
    cache.parse("c1", "h2", [tool("b")]);
    cache.keep("c1", pinned);
    expect(cache.has("c1", "h2")).toBe(true);
    const other = createParsedSnapshots(4);
    other.keep("c1", pinned);
    expect(other.has("c1", "h1")).toBe(true);
    expect(other.parse("c1", "h1", [tool("x")])).toBe(old);
  });
});

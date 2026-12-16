import { describe, expect, it } from "vitest";
import { ttlCache } from "./cache.js";

describe("ttlCache", () => {
  it("says whether a key has a fresh answer (KOBE-978) and reloads after the ttl", async () => {
    let now = 0;
    const cache = ttlCache<number>(1_000, () => now);
    let loads = 0;
    const load = async () => ++loads;
    expect(cache.has("a")).toBe(false);
    expect(await cache.get("a", load)).toBe(1);
    expect(cache.has("a")).toBe(true);
    expect(await cache.get("a", load)).toBe(1);
    now = 1_000;
    expect(cache.has("a")).toBe(false);
    expect(await cache.get("a", load)).toBe(2);
  });

  it("does not keep a failed load", async () => {
    const cache = ttlCache<number>(1_000, () => 0);
    await expect(cache.get("a", () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    await Promise.resolve();
    expect(cache.has("a")).toBe(false);
  });
});

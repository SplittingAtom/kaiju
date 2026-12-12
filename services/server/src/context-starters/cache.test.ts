import { describe, expect, it } from "vitest";
import { cacheKey, schemaVersion } from "./cache.js";

const base = {
  userId: "u1",
  agentId: null,
  abilities: ["run_sql", "read"],
  model: "small",
  versions: ["v1", "v2"],
};

describe("cacheKey (KOBE-1001, CS-8)", () => {
  it("is order-insensitive for artifacts and abilities", () => {
    expect(cacheKey(base)).toBe(
      cacheKey({ ...base, versions: ["v2", "v1"], abilities: ["read", "run_sql"] }),
    );
    expect(cacheKey(base)).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("changes with the member, agent, tools, model or any artifact version", () => {
    const k = cacheKey(base);
    expect(cacheKey({ ...base, userId: "u2" })).not.toBe(k);
    expect(cacheKey({ ...base, agentId: "a" })).not.toBe(k);
    expect(cacheKey({ ...base, abilities: ["read"] })).not.toBe(k);
    expect(cacheKey({ ...base, model: "big" })).not.toBe(k);
    expect(cacheKey({ ...base, versions: ["v1", "v3"] })).not.toBe(k);
  });

  it("versions a schema by its column names and types only", () => {
    const cols = [{ name: "a", type: "int" }];
    expect(schemaVersion("c", "table", "t", cols)).toBe(schemaVersion("c", "table", "t", cols));
    expect(schemaVersion("c", "table", "t", [{ name: "a", type: "text" }])).not.toBe(
      schemaVersion("c", "table", "t", cols),
    );
  });
});

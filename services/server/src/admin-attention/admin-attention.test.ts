import { describe, expect, it, vi } from "vitest";
import { ttlCache } from "./cache.js";
import { addTallies } from "./queues.js";
import { parseTeamReconcileState } from "./reconcile-state.js";
import { anySiteQueue } from "./site.js";
import { anyTeamQueue } from "./team.js";

// KOBE-850: the attention endpoints' building blocks.

describe("ttlCache", () => {
  it("answers from the cache within the time limit, loads again after it", async () => {
    let now = 0;
    const cache = ttlCache<number>(1000, () => now);
    const load = vi.fn(async () => now);
    expect(await cache.get("k", load)).toBe(0);
    now = 999;
    expect(await cache.get("k", load)).toBe(0);
    now = 1000;
    expect(await cache.get("k", load)).toBe(1000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps keys apart and never caches a failure", async () => {
    const cache = ttlCache<string>(1000, () => 0);
    await expect(cache.get("a", () => Promise.reject(new Error("db down")))).rejects.toThrow();
    expect(await cache.get("a", async () => "a")).toBe("a");
    expect(await cache.get("b", async () => "b")).toBe("b");
  });
});

describe("addTallies", () => {
  it("adds counts and keeps the oldest time", () => {
    expect(
      addTallies([
        { count: 1, oldestAt: "2026-11-20T00:00:00.000Z" },
        { count: 0, oldestAt: null },
        { count: 2, oldestAt: "2026-11-18T00:00:00.000Z" },
      ]),
    ).toEqual({ count: 3, oldestAt: "2026-11-18T00:00:00.000Z" });
    expect(addTallies([])).toEqual({ count: 0, oldestAt: null });
  });
});

describe("parseTeamReconcileState", () => {
  it("reads a stored result and ignores anything malformed", () => {
    const ok = { at: "2026-11-28T10:00:00.000Z", namespaces: 3, failed: 1 };
    expect(parseTeamReconcileState(JSON.stringify(ok))).toEqual(ok);
    expect(parseTeamReconcileState(undefined)).toBeNull();
    expect(parseTeamReconcileState("not json")).toBeNull();
    expect(parseTeamReconcileState(JSON.stringify({ ...ok, failed: -1 }))).toBeNull();
  });
});

describe("who may see a console's attention area", () => {
  it("Workspace: Team admins and memory stewards, not plain members or contributors", () => {
    expect(anyTeamQueue(new Set(["team.read", "team.chat"]))).toBe(false);
    expect(anyTeamQueue(new Set(["team.agents.build", "team.skills.publish"]))).toBe(false);
    expect(anyTeamQueue(new Set(["team.memory.curate"]))).toBe(true);
    expect(anyTeamQueue(new Set(["team.egress.manage"]))).toBe(true);
  });

  it("Site: admins, Skill reviewers and Site memory stewards", () => {
    expect(anySiteQueue({ siteRole: null, grants: [] })).toBe(false);
    expect(anySiteQueue({ siteRole: "admin", grants: [] })).toBe(true);
    expect(anySiteQueue({ siteRole: null, grants: ["skill_reviewer"] })).toBe(true);
    expect(anySiteQueue({ siteRole: null, grants: ["memory_steward"] })).toBe(true);
  });
});

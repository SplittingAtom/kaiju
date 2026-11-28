import { JOB_SETTING_KEYS } from "@kaiju/db";
import { describe, expect, it, vi } from "vitest";
import { ttlCache } from "./cache.js";
import { addTallies } from "./queues.js";
import {
  isCurrent,
  nextTeamReconcileState,
  parseTeamReconcileState,
  TEAM_RECONCILE_KEY,
} from "./reconcile-state.js";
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

describe("team reconcile record", () => {
  const T0 = new Date("2026-11-28T10:00:00.000Z");
  const later = (s: number) => new Date(T0.getTime() + s * 1000);

  it("reads a stored result and ignores anything malformed", () => {
    const ok = nextTeamReconcileState(null, { namespaces: 3, failed: 1 }, 300, T0);
    expect(parseTeamReconcileState(JSON.stringify(ok))).toEqual(ok);
    expect(parseTeamReconcileState(undefined)).toBeNull();
    expect(parseTeamReconcileState("not json")).toBeNull();
    expect(parseTeamReconcileState(JSON.stringify({ ...ok, failed: -1 }))).toBeNull();
  });

  it("keeps when failures began while they continue, and clears it once none fail", () => {
    const first = nextTeamReconcileState(null, { namespaces: 3, failed: 1 }, 300, T0);
    expect(first.firstFailedAt).toBe(T0.toISOString());
    const second = nextTeamReconcileState(first, { namespaces: 3, failed: 2 }, 300, later(300));
    expect(second).toMatchObject({ at: later(300).toISOString(), firstFailedAt: T0.toISOString() });
    const healed = nextTeamReconcileState(second, { namespaces: 3, failed: 0 }, 300, later(600));
    expect(healed.firstFailedAt).toBeNull();
    const again = nextTeamReconcileState(healed, { namespaces: 3, failed: 1 }, 300, later(900));
    expect(again.firstFailedAt).toBe(later(900).toISOString());
  });

  it("is job bookkeeping to kaiju restore, never data a person chose", () => {
    expect(JOB_SETTING_KEYS).toContain(TEAM_RECONCILE_KEY);
  });

  it("is stale after three intervals without a reconcile", () => {
    const rec = nextTeamReconcileState(null, { namespaces: 1, failed: 1 }, 300, T0);
    expect(isCurrent(rec, later(900))).toBe(true);
    expect(isCurrent(rec, later(901))).toBe(false);
    expect(isCurrent({ ...rec, intervalSeconds: 0 }, later(86_400))).toBe(true);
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

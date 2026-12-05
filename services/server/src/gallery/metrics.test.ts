import { describe, expect, it, vi } from "vitest";
import { addTeamRow, briefCache } from "./metrics.js";

const ID = "11111111-1111-4111-8111-111111111111";
const zero = {
  agentId: ID,
  runs: 0,
  lastRunAt: null,
  tokens: 0,
  workspaces: 0,
  schedules: { active: 0, paused: 0 },
};
const row = (over: Partial<Parameters<typeof addTeamRow>[1]> = {}) => ({
  agent_id: ID,
  runs: "0",
  last_run_at: null,
  tokens: "0",
  active: "0",
  paused: "0",
  ...over,
});

describe("addTeamRow (KOBE-891)", () => {
  it("sums counts, keeps the newest run and counts a using Workspace once", () => {
    const a = addTeamRow(
      zero,
      row({ runs: "2", tokens: "100", last_run_at: "2026-12-01T00:00:00Z" }),
    );
    const b = addTeamRow(
      a,
      row({ runs: "1", tokens: "5", active: "1", last_run_at: new Date("2026-11-01T00:00:00Z") }),
    );
    expect(b).toEqual({
      agentId: ID,
      runs: 3,
      lastRunAt: "2026-12-01T00:00:00.000Z",
      tokens: 105,
      workspaces: 2,
      schedules: { active: 1, paused: 0 },
    });
    expect(zero.runs).toBe(0);
  });

  it("does not count a Workspace whose only schedule is paused as using the agent", () => {
    expect(addTeamRow(zero, row({ paused: "2" }))).toMatchObject({
      workspaces: 0,
      schedules: { active: 0, paused: 2 },
    });
  });
});

describe("briefCache (KOBE-891)", () => {
  it("serves one answer within the TTL and shares an in-flight load", async () => {
    let t = 0;
    const load = vi.fn(async () => t);
    const get = briefCache(load, { ttlMs: 60_000, now: () => t });
    const [x, y] = await Promise.all([get(), get()]);
    expect([x, y]).toEqual([0, 0]);
    t = 59_999;
    expect(await get()).toBe(0);
    expect(load).toHaveBeenCalledTimes(1);
    t = 60_000;
    expect(await get()).toBe(60_000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not keep a failed load", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(1);
    const get = briefCache(load, { now: () => 0 });
    await expect(get()).rejects.toThrow("down");
    expect(await get()).toBe(1);
  });
});

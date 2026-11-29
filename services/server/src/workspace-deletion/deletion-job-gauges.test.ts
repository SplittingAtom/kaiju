import { describe, expect, it } from "vitest";
import { kaijuMetrics, metrics } from "@kaiju/telemetry";
import { WorkspaceDeletionJob } from "./deletion-job.js";

/**
 * KOBE-797 review L5: a replica that is not (or no longer) the deletion job's leader zeroes the
 * job's gauges, so `max()` over replicas reads the current leader's values, not a former leader's.
 */
describe("workspace deletion gauges on a replica that does not lead", () => {
  const job = (ran: boolean, paused = false) =>
    new WorkspaceDeletionJob({
      paused,
      log: { warn: () => undefined, error: () => undefined, info: () => undefined },
      lock: {
        runExclusive: () => Promise.resolve(ran ? { ran: true, value: undefined } : { ran: false }),
      },
    } as never);

  async function seedStale(): Promise<void> {
    for (const state of ["requested", "pending_deletion", "deleting", "deleted"]) {
      kaijuMetrics.workspaceDeletions.set({ state }, 3);
    }
    kaijuMetrics.workspaceDeletionHalted.set({ reason: "failed" }, 2);
    kaijuMetrics.workspaceDeletionNamespacesStuck.set({}, 1);
  }

  async function expectZeroed(): Promise<void> {
    for (const state of ["requested", "pending_deletion", "deleting", "deleted"]) {
      expect(await metrics.value("kaiju_workspace_deletions", { state }), state).toBe(0);
    }
    expect(await metrics.value("kaiju_workspace_deletion_halted", { reason: "failed" })).toBe(0);
    expect(await metrics.value("kaiju_workspace_deletion_namespaces_stuck", {})).toBe(0);
  }

  it("zeroes them when another replica holds the leader lock", async () => {
    await seedStale();
    await job(false).runOnce();
    await expectZeroed();
  });

  it("zeroes them while deletions are paused", async () => {
    await seedStale();
    await job(true, true).runOnce();
    await expectZeroed();
  });
});

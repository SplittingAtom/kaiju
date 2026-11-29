import { describe, expect, it } from "vitest";
import type { RunTransition } from "@kaiju/protocol";
import { metrics } from "@kaiju/telemetry";
import {
  recordApprovalAsked,
  recordApprovalSettled,
  recordRunTransition,
  recordTeamReconcile,
} from "./record.js";
import { refreshSiteGauges } from "./site-gauges.js";

const TEAM = "0f8fad5b-d9cb-469f-a165-70867728950e";

function transition(from: string, to: string, extra: Record<string, unknown> = {}): RunTransition {
  return {
    run: {
      run_id: "r1",
      thread_id: "t1",
      team_id: TEAM,
      status: to,
      trigger: "user",
      approval_mode: "ask",
      last_seq: 0,
      ...extra,
    },
    from,
    to,
    cause: "dequeued",
    at: "2026-11-29T00:01:00.000Z",
  } as unknown as RunTransition;
}

describe("run metrics (KOBE-854 ac-3)", () => {
  it("counts a start (queued → running) by trigger", async () => {
    const before = await metrics.value("kaiju_runs_started_total", { kind: "user" });
    recordRunTransition(transition("queued", "running"));
    recordRunTransition(transition("waiting_approval", "running"));
    expect(await metrics.value("kaiju_runs_started_total", { kind: "user" })).toBe(before + 1);
  });

  it("counts a final state by outcome with its duration; never the team without the switch", async () => {
    const before = await metrics.value("kaiju_runs_finished_total", { outcome: "completed" });
    recordRunTransition(
      transition("running", "completed", {
        started_at: "2026-11-29T00:00:00.000Z",
        ended_at: "2026-11-29T00:00:30.000Z",
      }),
    );
    // A repeated terminal → terminal report is not a second end.
    recordRunTransition(transition("completed", "completed"));
    expect(await metrics.value("kaiju_runs_finished_total", { outcome: "completed" })).toBe(
      before + 1,
    );
    expect(await metrics.value("kaiju_run_duration_seconds", { outcome: "completed" })).toBe(1);
    const text = await metrics.text();
    expect(text).toContain('kaiju_run_duration_seconds_bucket{outcome="completed",le="30"} 1');
    expect(text).not.toContain(TEAM);
    expect(text).not.toContain("t1");
  });
});

describe("approval metrics", () => {
  it("counts asked, answered and expired, with the wait by outcome", async () => {
    const created = new Date("2026-11-29T00:00:00Z");
    recordApprovalAsked();
    recordApprovalSettled({
      status: "allowed",
      createdAt: created,
      decidedAt: new Date(created.getTime() + 5_000),
    });
    recordApprovalSettled({
      status: "expired",
      createdAt: created,
      decidedAt: new Date(created.getTime() + 3_600_000),
    });
    recordApprovalSettled({ status: "pending", createdAt: created, decidedAt: null });
    expect(await metrics.value("kaiju_approvals_requested_total")).toBe(1);
    expect(await metrics.value("kaiju_approvals_answered_total", { outcome: "approved" })).toBe(1);
    expect(await metrics.value("kaiju_approvals_expired_total")).toBe(1);
    expect(await metrics.value("kaiju_approval_wait_seconds", { outcome: "approved" })).toBe(1);
    expect(await metrics.value("kaiju_approval_wait_seconds", { outcome: "expired" })).toBe(1);
  });
});

describe("team reconcile and site gauges", () => {
  it("counts reconcile passes and failed teams", async () => {
    recordTeamReconcile({ failed: 0, durationMs: 1200 });
    recordTeamReconcile({ failed: 2, durationMs: 800 });
    expect(await metrics.value("kaiju_team_reconcile_runs_total", { outcome: "ok" })).toBe(1);
    expect(await metrics.value("kaiju_team_reconcile_runs_total", { outcome: "failed" })).toBe(1);
    expect(await metrics.value("kaiju_team_reconcile_failures_total")).toBe(2);
    expect(await metrics.value("kaiju_job_runs_total", { job: "team-reconcile" })).toBe(2);
  });

  it("sets the awake-sandbox and waiting-approval gauges from the site counts", async () => {
    await refreshSiteGauges(() => Promise.resolve({ awakeSandboxes: 3, waitingApprovals: 2 }));
    expect(await metrics.value("kaiju_sandboxes_awake")).toBe(3);
    expect(await metrics.value("kaiju_approvals_waiting")).toBe(2);
  });
});

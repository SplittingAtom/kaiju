import { isTerminalRunStatus, type RunTransition } from "@kaiju/protocol";
import { countBackgroundFailure, kaijuMetrics, secondsSince } from "@kaiju/telemetry";

/**
 * The server's domain metrics (KOBE-854), recorded from facts the code already has. Labels are
 * closed enums only (docs/metrics.md); ids never leave as labels except the opaque team, and only
 * behind `metrics.teamLabel`.
 */

/**
 * A run transition after its commit: starts (queued → running) and final states. Message runs
 * only: notebook cells, compactions and branch summaries are created running (they never start
 * from the queue), so counting their ends would make finished outrun started.
 */
export function recordRunTransition(t: RunTransition, kind: string): void {
  if (kind !== "message") return;
  const team = t.run.team_id;
  if (t.from === "queued" && t.to === "running") {
    kaijuMetrics.runsStarted.inc({ kind: t.run.trigger }, 1, team);
    return;
  }
  if (!isTerminalRunStatus(t.to) || isTerminalRunStatus(t.from)) return;
  kaijuMetrics.runsFinished.inc({ outcome: t.to }, 1, team);
  const started = t.run.started_at;
  if (started) {
    const ended = t.run.ended_at ? Date.parse(t.run.ended_at) : Date.parse(t.at);
    kaijuMetrics.runDuration.observe(
      { outcome: t.to },
      secondsSince(Date.parse(started), Number.isFinite(ended) ? ended : Date.now()),
    );
  }
}

/** An approval was asked of a member. */
export function recordApprovalAsked(): void {
  kaijuMetrics.approvalsRequested.inc({});
}

/** The asking replica saw the approval's final state: answered or expired, and how long it took. */
export function recordApprovalSettled(row: {
  readonly status: string;
  readonly createdAt: Date;
  readonly decidedAt: Date | null;
}): void {
  const wait = secondsSince(row.createdAt, (row.decidedAt ?? new Date()).getTime());
  if (row.status === "allowed" || row.status === "denied") {
    const outcome = row.status === "allowed" ? "approved" : "denied";
    kaijuMetrics.approvalsAnswered.inc({ outcome });
    kaijuMetrics.approvalWait.observe({ outcome }, wait);
  } else if (row.status === "expired") {
    kaijuMetrics.approvalsExpired.inc({});
    kaijuMetrics.approvalWait.observe({ outcome: "expired" }, wait);
  }
}

/** KOBE-1169: an agent question (`ask_user`) ended; how long its card waited, unless declined. */
export function recordAgentQuestionResolved(row: {
  readonly status: string;
  readonly createdAt: Date;
  readonly answeredAt: Date | null;
}): void {
  kaijuMetrics.agentQuestions.inc({ status: row.status });
  if (row.status === "declined") return;
  const wait = secondsSince(row.createdAt, (row.answeredAt ?? new Date()).getTime());
  kaijuMetrics.agentQuestionWait.observe({ status: row.status }, wait);
}

/** One team namespace reconcile pass (any replica that holds the lock). */
export function recordTeamReconcile(s: {
  readonly failed: number;
  readonly generationSkipped?: number;
  readonly durationMs: number;
}): void {
  kaijuMetrics.teamReconcileRuns.inc({ outcome: s.failed > 0 ? "failed" : "ok" });
  kaijuMetrics.teamReconcileFailures.inc({}, s.failed);
  // KOBE-1166: namespaces left to the current config generation by a stale process.
  if (s.generationSkipped) {
    kaijuMetrics.teamReconcileGenerationSkips.inc({ kind: "reconcile" }, s.generationSkipped);
  }
  kaijuMetrics.jobRuns.inc({ task: "team-reconcile", outcome: s.failed > 0 ? "failed" : "ok" });
  if (s.failed > 0) countBackgroundFailure("team-reconcile");
  kaijuMetrics.jobDuration.observe({ task: "team-reconcile" }, s.durationMs / 1000);
}

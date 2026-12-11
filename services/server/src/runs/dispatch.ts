import { isActiveRunStatus } from "@kaiju/protocol";
import { SYSTEM_ACTOR, sql, type KaijuDb } from "@kaiju/db";
import type { Logger } from "pino";
import { recordAudit } from "../audit/record.js";
import { withAppendTx } from "../event-stream/append.js";
import type { CommandOutcome, SandboxRouter } from "../sandbox-wire/types.js";
import { effectiveModelLimits, type ModelTokenDefaults } from "../models/token-limits.js";
import { budgetStoppedEvent, failedEvent, restartPlanInTx, type StartPlan } from "./lifecycle.js";
import type { RunAgentResolver } from "./seams.js";
import {
  applyTransition,
  clearStop,
  lockRunRow,
  lockThreadRow,
  requestStop,
  type AppliedTransition,
} from "./store.js";
import {
  stalledMinutesInTx,
  type LostStart,
  type PendingStop,
  type StaleCompaction,
  type StalledRun,
} from "./sweeper.js";
import { endRunInTx } from "../sandbox-wire/run-state.js";
import { failureInfo } from "./failure-codes.js";

/** Timings the dispatcher uses (a subset of `RunTuning`). */
export interface DispatchTuning {
  readonly stopGraceMs: number;
  /** A lost start younger than this is re-sent; older ones fail `start_lost`. */
  readonly restartWindowMs: number;
  /** A pending stop older than this is given up (the sandbox is gone or never answers). */
  readonly stopGiveUpMs: number;
  /** A message run with no new event this long is failed `no_progress` (KOBE-994). */
  readonly progressDeadlineMs: number;
}

export interface DispatchHost {
  readonly db: KaijuDb;
  readonly router: SandboxRouter;
  readonly agents: RunAgentResolver;
  readonly tuning: DispatchTuning;
  /** Limits of models without their own in the catalog (KOBE-259). */
  readonly modelTokenDefaults: ModelTokenDefaults;
  readonly log: Logger;
  closed(): boolean;
  emit(teamId: string, transitions: readonly AppliedTransition[]): void;
  advance(teamId: string, threadId: string): Promise<void>;
  track(task: Promise<unknown>): void;
  /**
   * Starts the run's memory query embedding (KOBE-409 review M1) as the start is sent, so it runs
   * beside the sandbox claim or wake and selection only waits for its answer. Never blocks.
   */
  prefetchQuery?(query: QueryPrefetch): void;
}

/** What the early query embedding needs (`MemoryEmbeddings.prefetchQuery`). */
export interface QueryPrefetch {
  readonly teamId: string;
  readonly userId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly message: string;
}

export interface StopTarget {
  readonly teamId: string;
  readonly ownerUserId: string;
  readonly runId: string;
  readonly threadId: string;
}

/** Outcomes after which a stop is worth sending again (the sandbox may still run the run). */
const TRANSIENT = new Set(["timeout", "connection_lost", "unavailable"]);

const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/**
 * Everything the orchestrator sends to sandboxes after a commit: `run.start`, Stop's abort, budget
 * stops. Each is backed by durable state written in the committing transaction (`running` run
 * without a lease; `runs.stop_mode`), so the sweep finishes the job when the replica that should
 * have sent it died (`recoverStart`, `recoverStop`).
 */
export class RunDispatcher {
  readonly #h: DispatchHost;

  constructor(host: DispatchHost) {
    this.#h = host;
  }

  /** Sends `run.start`; a start that no sandbox took fails the run here (KOBE-24 contract). */
  async start(plan: StartPlan): Promise<void> {
    try {
      this.#h.prefetchQuery?.({
        teamId: plan.teamId,
        userId: plan.ownerUserId,
        threadId: plan.threadId,
        runId: plan.runId,
        message: plan.input,
      });
    } catch (err) {
      this.#h.log.warn({ err, run_id: plan.runId }, "memory query embedding not started early");
    }
    const outcome = await this.#h.router.startRun(
      { teamId: plan.teamId, userId: plan.ownerUserId },
      {
        runId: plan.runId,
        threadId: plan.threadId,
        message: plan.input,
        ...(plan.attachments === undefined ? {} : { attachments: plan.attachments }),
        ...(plan.project === undefined ? {} : { project: plan.project }),
        ...(plan.mcp === undefined ? {} : { mcp: plan.mcp }),
        ...(plan.parentEntryId !== null ? { parentEntryId: plan.parentEntryId } : {}),
        ...(plan.appCards === undefined ? {} : { appCards: plan.appCards }),
        ...(plan.viewing === undefined ? {} : { viewing: plan.viewing }),
        config: {
          ...plan.config,
          ...(plan.modelLimits === undefined
            ? {}
            : {
                model_limits: effectiveModelLimits(plan.modelLimits, this.#h.modelTokenDefaults),
              }),
          agent:
            plan.agent === null || plan.agent.version === null
              ? null
              : { agent_id: plan.agent.agentId, version: plan.agent.version },
          approval_mode: plan.approvalMode,
        },
      },
    );
    if (outcome.ok || this.#h.closed()) return;
    // Pi's refusals are fixed reasons ("thread has an active run", "could not start Pi"): kept,
    // capped, for the operator; other codes say all there is.
    const detail = /^pi_/.test(outcome.error.code)
      ? outcome.error.message.slice(0, 160)
      : undefined;
    this.#h.log.warn(
      { run_id: plan.runId, code: outcome.error.code, ...(detail ? { detail } : {}) },
      "run.start failed",
    );
    await this.#startFailed(plan, outcome.error.code);
  }

  /**
   * The wire already ended runs whose `run.start` the sandbox rejected. Without a lease nobody else
   * will end the run, so it fails here; with a lease the wire owns it (a reconnect resumes it, its
   * sweep interrupts it) — except after a timeout, when the sandbox holds the run but doesn't
   * answer: fail it and (durably) ask the sandbox to abort.
   */
  async #startFailed(plan: StartPlan, code: string): Promise<void> {
    const { db } = this.#h;
    const ended = await withAppendTx(db, plan.teamId, async (tx) => {
      const thread = await lockThreadRow(tx, plan.teamId, plan.threadId);
      const run = await lockRunRow(tx, plan.teamId, plan.runId);
      if (!thread || !run || !isActiveRunStatus(run.status)) return undefined;
      const lease = await tx.execute(sql`
        SELECT 1 FROM sandbox_run_leases WHERE team_id = ${plan.teamId} AND run_id = ${plan.runId}`);
      const leased = lease.rows.length > 0;
      if (leased && code !== "timeout") return undefined;
      const applied = await applyTransition(tx, thread, run, "failed", "error", failedEvent(code));
      if (leased) await requestStop(tx, plan.teamId, plan.runId, "abort");
      return { transition: applied.transition, leased };
    });
    if (!ended) return;
    this.#h.emit(plan.teamId, [ended.transition]);
    if (ended.leased) this.#h.track(this.sendStop(plan, "abort"));
    await this.#h.advance(plan.teamId, plan.threadId);
  }

  /**
   * Sends a pending stop (`runs.stop_mode`) and clears it once the sandbox answered. A sandbox
   * that is not connected is not woken for it: its next `hello` doesn't list ended runs, and the
   * agent aborts runs the server doesn't list (KOBE-24).
   */
  async sendStop(
    run: StopTarget,
    mode: "abort" | "after_step",
  ): Promise<CommandOutcome | undefined> {
    const { db, router } = this.#h;
    const target = { teamId: run.teamId, userId: run.ownerUserId };
    const clear = () =>
      withAppendTx(db, run.teamId, (tx) => clearStop(tx, run.teamId, run.runId, mode));
    if (!(await router.isConnected(target, run.threadId))) {
      await clear();
      return undefined;
    }
    const outcome = await router.stopRun(target, {
      runId: run.runId,
      threadId: run.threadId,
      mode,
      // The contract's reasons: a failed start's abort uses the closest one.
      reason: mode === "after_step" ? "budget_exhausted" : "user_cancelled",
    });
    if (!this.#h.closed() && (outcome.ok || !TRANSIENT.has(outcome.error.code))) await clear();
    return outcome;
  }

  /** Stop (D17): abort in the sandbox, then start the next queued run (after Pi's abort or a grace). */
  async stopThenAdvance(run: StopTarget): Promise<void> {
    const stop = this.sendStop(run, "abort");
    this.#h.track(stop);
    await Promise.race([stop, delay(this.#h.tuning.stopGraceMs)]);
    await this.#h.advance(run.teamId, run.threadId);
  }

  /** D30: let the current step finish, then end the run `budget_stopped` if Pi didn't settle it. */
  async budgetStopActive(run: StopTarget, scope: "site" | "team" | "user"): Promise<void> {
    await this.sendStop(run, "after_step");
    if (this.#h.closed()) return;
    await this.#endBudgetStopped(run, scope);
  }

  async #endBudgetStopped(run: StopTarget, scope: "site" | "team" | "user"): Promise<void> {
    const { teamId, runId, threadId } = run;
    const ended = await withAppendTx(this.#h.db, teamId, async (tx) => {
      const thread = await lockThreadRow(tx, teamId, threadId);
      const row = await lockRunRow(tx, teamId, runId);
      if (!thread || !row || !isActiveRunStatus(row.status)) return undefined;
      const applied = await applyTransition(
        tx,
        thread,
        row,
        "budget_stopped",
        "budget_exhausted",
        budgetStoppedEvent(scope),
      );
      await recordAudit(tx, {
        action: "run.budget_stopped",
        actor: SYSTEM_ACTOR,
        teamId,
        target: { runId, threadId, scope },
      });
      return applied.transition;
    });
    if (!ended) return;
    this.#h.emit(teamId, [ended]);
    await this.#h.advance(teamId, threadId);
  }

  /**
   * A `running` run whose `run.start` was never delivered (its replica died between commit and
   * send): re-send it while it is recent — no lease means no sandbox ever had it, so this cannot
   * run the prompt twice — else fail it `start_lost`.
   */
  async recoverStart(lost: LostStart): Promise<void> {
    const recent = lost.ageMs < this.#h.tuning.restartWindowMs;
    const out = await withAppendTx(this.#h.db, lost.teamId, async (tx) => {
      const thread = await lockThreadRow(tx, lost.teamId, lost.threadId);
      const run = await lockRunRow(tx, lost.teamId, lost.runId);
      if (!thread || !run || run.status !== "running") return undefined;
      const inFlight = await tx.execute(sql`
        SELECT 1 FROM sandbox_run_leases WHERE team_id = ${lost.teamId} AND run_id = ${lost.runId}
        UNION ALL
        SELECT 1 FROM sandbox_commands
         WHERE team_id = ${lost.teamId} AND run_id = ${lost.runId}
           AND kind IN ('run.start', 'thread.compact', 'thread.branch_summary', 'notebook.execute')
           AND status IN ('pending', 'delivered')`);
      if (inFlight.rows.length > 0) return undefined;
      // A compaction (KOBE-213) is never re-sent: its requester has given up; it fails.
      if (recent && run.kind === "message") {
        const plan = await restartPlanInTx(tx, this.#h.agents, thread, run);
        if (plan) return { plan };
      }
      const applied = await applyTransition(
        tx,
        thread,
        run,
        "failed",
        "error",
        failedEvent("start_lost"),
      );
      return { transition: applied.transition };
    });
    if (!out) return;
    if ("plan" in out) {
      this.#h.log.warn({ run_id: lost.runId }, "re-sending a lost run.start");
      this.#h.track(this.start(out.plan));
      return;
    }
    this.#h.emit(lost.teamId, [out.transition]);
    await this.#h.advance(lost.teamId, lost.threadId);
  }

  /**
   * A message run with no progress past `progressDeadlineMs` (KOBE-994): it fails visibly with
   * `no_progress`, Pi is told (durably) to abort it if a sandbox holds it, and the queue moves on
   * (in an active Workspace only). Re-checked under the thread and run locks.
   */
  async failStalledRun(stalled: StalledRun): Promise<void> {
    const { teamId, runId, threadId } = stalled;
    const out = await withAppendTx(this.#h.db, teamId, async (tx) => {
      const thread = await lockThreadRow(tx, teamId, threadId);
      const run = await lockRunRow(tx, teamId, runId);
      // Another replica's sweep may have failed it first: then the run is no longer running.
      if (!thread || !run || run.status !== "running") return undefined;
      const idleMinutes = await stalledMinutesInTx(
        tx,
        teamId,
        runId,
        this.#h.tuning.progressDeadlineMs,
      );
      if (idleMinutes === undefined) return undefined;
      const applied = await applyTransition(
        tx,
        thread,
        run,
        "failed",
        "error",
        failedEvent("no_progress"),
      );
      const lease = await tx.execute(sql`
        SELECT 1 FROM sandbox_run_leases WHERE team_id = ${teamId} AND run_id = ${runId}`);
      const leased = lease.rows.length > 0;
      if (leased) await requestStop(tx, teamId, runId, "abort");
      await recordAudit(tx, {
        action: "run.failed_stalled",
        actor: SYSTEM_ACTOR,
        teamId,
        target: { runId, threadId, idleMinutes },
      });
      return { transition: applied.transition, leased, ownerUserId: thread.ownerUserId };
    });
    if (!out) return;
    this.#h.log.warn({ run_id: runId, team_id: teamId }, "failed a run with no progress");
    this.#h.emit(teamId, [out.transition]);
    if (!out.leased) {
      if (stalled.advance) await this.#h.advance(teamId, threadId);
      return;
    }
    // Like Stop: the next queued run waits for Pi's abort (or the grace period), in the
    // background so one sweep pass never waits for several sandboxes in turn.
    const target: StopTarget = { teamId, runId, threadId, ownerUserId: out.ownerUserId };
    if (stalled.advance) this.#h.track(this.stopThenAdvance(target));
    else this.#h.track(this.sendStop(target, "abort"));
  }

  /**
   * A compaction past its deadline (KOBE-213): nobody will end it any more. It fails, Pi is told
   * (durably) to abort it if a sandbox still holds it, and the thread's queue moves on.
   */
  async failStaleCompaction(stale: StaleCompaction): Promise<void> {
    const out = await withAppendTx(this.#h.db, stale.teamId, async (tx) => {
      const { ended } = await endRunInTx(tx, stale.teamId, stale.runId, {
        status: "failed",
        error: failureInfo("timeout", "start_failed"),
      });
      if (!ended) return { ended, leased: false };
      const lease = await tx.execute(sql`
        SELECT 1 FROM sandbox_run_leases WHERE team_id = ${stale.teamId} AND run_id = ${stale.runId}`);
      const leased = lease.rows.length > 0;
      if (leased) await requestStop(tx, stale.teamId, stale.runId, "abort");
      const target = {
        threadId: stale.threadId,
        runId: stale.runId,
        outcome: "timed_out",
      } as const;
      await recordAudit(
        tx,
        stale.kind === "branch_summary"
          ? {
              action: "thread.branch_summarized",
              actor: SYSTEM_ACTOR,
              teamId: stale.teamId,
              target,
            }
          : { action: "thread.compacted", actor: SYSTEM_ACTOR, teamId: stale.teamId, target },
      );
      return { ended, leased };
    });
    if (!out.ended) return;
    this.#h.log.warn(
      { run_id: stale.runId, kind: stale.kind },
      `failed a ${stale.kind === "branch_summary" ? "branch summary" : "compaction"} run past its deadline`,
    );
    if (out.leased) this.#h.track(this.sendStop(stale, "abort"));
    await this.#h.advance(stale.teamId, stale.threadId);
  }

  /** A stop whose sender died (or that the sandbox didn't answer): send it again, or give up. */
  async recoverStop(pending: PendingStop): Promise<void> {
    const run: StopTarget = pending;
    if (pending.ageMs > this.#h.tuning.stopGiveUpMs) {
      this.#h.log.warn({ run_id: pending.runId }, "giving up a stop the sandbox never answered");
      await withAppendTx(this.#h.db, pending.teamId, (tx) =>
        clearStop(tx, pending.teamId, pending.runId, pending.mode),
      );
      if (pending.mode === "after_step" && pending.budgetScope !== null) {
        await this.#endBudgetStopped(run, pending.budgetScope);
      }
      return;
    }
    if (pending.mode === "after_step" && pending.budgetScope !== null) {
      await this.budgetStopActive(run, pending.budgetScope);
      return;
    }
    await this.sendStop(run, pending.mode);
  }
}

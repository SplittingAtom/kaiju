import { countBackgroundFailure } from "@kaiju/telemetry";
import type { Logger } from "pino";
import type { ActorContext, ConnectorTaskFailure } from "@kaiju/protocol";
import { teams, teamStateIn, withTeam, WORKING_TEAM_STATES, type KaijuDb } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import type { ServerRunOrchestrator } from "../../runs/orchestrator/contract.js";
import type { TaskAnswer, TaskCaller, TaskRequest } from "./caller.js";
import { backoffOf, pollIntervalOf, TASK_MAX_POLL_ERRORS, TASK_TICK_MS } from "./limits.js";
import { notifyTaskEnded } from "./notify.js";
import { resumeClientKey, resumeMessage } from "./resume.js";
import {
  claimDue,
  drop,
  dropOrphans,
  finish,
  reschedule,
  taskWorkOf,
  type CancelCause,
  type ClaimedTask,
} from "./store.js";

/**
 * The parked connector task poller (KOBE-987, MCP-5; TK-1 "park and resume"). Every server
 * replica ticks; per Workspace it leases the tasks that need work (`claimDue`: `FOR UPDATE SKIP
 * LOCKED` and a lease, so two replicas never poll or resume one task at once), then, with no
 * transaction held, asks mcp-proxy (`/internal/v1/tasks`, the task member's credential):
 *
 * - **poll** (`tasks/get`) when due, honouring the connector's interval within Kaiju's bounds;
 *   `working` / `input_required` keep the task open (the card shows the state and message;
 *   answering `input_required` is MCP-4's, KOBE-986); `completed` posts the result into the
 *   conversation as a new run of the thread's owner (client key `connector-task:<id>`: a retry or
 *   another replica gets the same run) and then marks the task completed; `failed` and the
 *   upstream's own `cancelled` end it (the card says so);
 * - **cancel** (`tasks/cancel`) when the member stopped it, its run was stopped, or its
 *   conversation was deleted (the row is then dropped);
 * - **expire** it past its time-to-live.
 *
 * A task that fails or expires also sends its member an in-app notice (`notify.ts`, KOBE-1024), in
 * the transaction of the same leased state change; the agent is not woken.
 *
 * Failed polls back off and give up after {@link TASK_MAX_POLL_ERRORS}. Nothing keeps a sandbox
 * open, and a restart loses nothing: the next tick (on any replica) picks up from the table.
 */
export interface TaskPollerOptions {
  readonly db: KaijuDb;
  readonly caller: TaskCaller;
  /** The task member's credential for the connector (`McpService.revealForMember`). */
  readonly reveal: (
    teamId: string,
    userId: string,
    connectorId: string,
  ) => Promise<
    | { readonly ok: true; readonly credential: TaskRequest["credential"] }
    | { readonly ok: false; readonly failure: string }
  >;
  readonly runs: Pick<ServerRunOrchestrator, "submitMessage">;
  readonly log: Logger;
  readonly now?: () => Date;
}

const SYSTEM = { kind: "system" as const, id: null };

/** The thread owner continues their conversation; the run gate checks membership and state. */
const ownerActor = (teamId: string, userId: string): ActorContext => ({
  user_id: userId,
  team_id: teamId,
  site_role: "user",
  team_role: "member",
});

export class ConnectorTaskPoller {
  readonly #o: TaskPollerOptions;
  #timer: NodeJS.Timeout | undefined;
  #running = false;
  #current: Promise<unknown> = Promise.resolve();

  constructor(options: TaskPollerOptions) {
    this.#o = options;
  }

  start(everyMs = TASK_TICK_MS): void {
    const run = () => {
      if (this.#running) return;
      this.#running = true;
      this.#current = this.tick()
        .catch((err: unknown) => {
          countBackgroundFailure("connector-tasks");
          this.#o.log.error({ err }, "connector task tick failed");
        })
        .finally(() => {
          this.#running = false;
        });
    };
    this.#timer = setInterval(run, everyMs);
    this.#timer.unref();
  }

  stop(): Promise<unknown> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    return this.#current;
  }

  #now(): Date {
    return this.#o.now?.() ?? new Date();
  }

  /** One pass over every working Workspace; returns how many tasks it worked on. */
  async tick(): Promise<number> {
    const all = await this.#o.db
      .select({ id: teams.id })
      .from(teams)
      .where(teamStateIn(WORKING_TEAM_STATES));
    let worked = 0;
    for (const { id: teamId } of all) {
      try {
        const claimed = await withTeam(this.#o.db, teamId, async (tx) => {
          // Most Workspaces have no task: one cheap check instead of the delete and the claim.
          const work = await taskWorkOf(tx, teamId);
          if (work.orphans) await dropOrphans(tx, teamId);
          return work.open ? claimDue(tx, teamId, this.#now()) : [];
        });
        for (const task of claimed) {
          await this.#work(task).catch((err: unknown) =>
            this.#o.log.error({ err, team_id: teamId, task: task.id }, "connector task failed"),
          );
          worked += 1;
        }
      } catch (err) {
        this.#o.log.error({ err, team_id: teamId }, "connector task pass failed for a team");
      }
    }
    return worked;
  }

  async #work(task: ClaimedTask): Promise<void> {
    const cause = cancelCauseOf(task);
    if (cause !== undefined) return this.#cancel(task, cause);
    if (task.expiresAt.getTime() <= this.#now().getTime()) {
      return this.#end(task, "expired", "expired");
    }
    if (task.connector.deleted) return this.#end(task, "failed", "upstream_failed");
    const answer = await this.#request(task, "tasks/get");
    if (answer === "not_connected") return this.#end(task, "failed", "not_connected");
    if (!answer.ok || answer.task === undefined) return this.#failedPoll(task);
    const polled = answer.task;
    const interval = pollIntervalOf(polled.poll_interval_ms ?? task.pollIntervalMs);
    switch (polled.status) {
      case "working":
      case "input_required":
        await this.#in(task, (tx, now) =>
          reschedule(
            tx,
            task,
            {
              state: polled.status as "working" | "input_required",
              statusMessage: polled.status_message ?? null,
              pollIntervalMs: interval,
              pollErrors: 0,
              nextPollAt: new Date(now.getTime() + interval),
            },
            now,
          ),
        );
        return;
      case "completed":
        return this.#resume(task, polled.result ?? {}, polled.status_message);
      case "failed":
        return this.#end(task, "failed", "task_failed", polled.status_message);
      case "cancelled":
        // The connector cancelled it on its own: nothing to send.
        await this.#in(task, (tx, now) =>
          finish(
            tx,
            task,
            { state: "cancelled", statusMessage: polled.status_message ?? null },
            now,
          ),
        );
        return;
    }
  }

  /** The member's credential, then the proxy; `not_connected` when there is none any more. */
  async #request(
    task: ClaimedTask,
    method: TaskRequest["method"],
  ): Promise<TaskAnswer | "not_connected"> {
    let credential: TaskRequest["credential"];
    if (task.connector.authKind !== "none") {
      const revealed = await this.#o.reveal(task.teamId, task.userId, task.connectorId);
      if (!revealed.ok) {
        return revealed.failure === "unavailable"
          ? { ok: false, failure: "credential_unavailable" }
          : "not_connected";
      }
      credential = revealed.credential;
    }
    return this.#o.caller.request({
      connectorId: task.connectorId,
      url: task.connector.url,
      method,
      taskId: task.taskId,
      ...(credential === undefined ? {} : { credential }),
    });
  }

  async #failedPoll(task: ClaimedTask): Promise<void> {
    const errors = task.pollErrors + 1;
    if (errors >= TASK_MAX_POLL_ERRORS) return this.#end(task, "failed", "upstream_failed");
    await this.#in(task, (tx, now) =>
      reschedule(
        tx,
        task,
        {
          state: task.state === "input_required" ? "input_required" : "working",
          pollErrors: errors,
          nextPollAt: new Date(now.getTime() + backoffOf(task.pollIntervalMs, errors)),
        },
        now,
      ),
    );
  }

  /** Runs `fn` in the task's team; the lease token in every write keeps it to the lease holder. */
  #in(
    task: ClaimedTask,
    fn: (tx: Parameters<Parameters<typeof withTeam>[2]>[0], now: Date) => Promise<unknown>,
  ): Promise<unknown> {
    return withTeam(this.#o.db, task.teamId, (tx) => fn(tx, this.#now()));
  }

  async #resume(
    task: ClaimedTask,
    result: Record<string, unknown>,
    statusMessage: string | undefined,
  ): Promise<void> {
    if (task.threadId === null || task.ownerUserId === null) {
      return this.#end(task, "failed", "resume_failed");
    }
    let runId: string;
    try {
      const submitted = await this.#o.runs.submitMessage(
        ownerActor(task.teamId, task.ownerUserId),
        {
          thread_id: task.threadId,
          content: resumeMessage(task.connector.name, task.tool, result),
          trigger: "user",
        },
        { clientKey: resumeClientKey(task.id), connectorTask: true },
      );
      runId = submitted.run_id;
    } catch (err) {
      // Isolation not ready, a lock timeout, a budget stop: the result stays with the connector
      // until its time-to-live, so try again later (and give up after as many as a poll gets).
      this.#o.log.warn({ err, task: task.id }, "connector task result could not be posted");
      const errors = task.pollErrors + 1;
      if (errors >= TASK_MAX_POLL_ERRORS) return this.#end(task, "failed", "resume_failed");
      await this.#in(task, (tx, now) =>
        reschedule(
          tx,
          task,
          {
            state: "working",
            pollErrors: errors,
            nextPollAt: new Date(now.getTime() + backoffOf(task.pollIntervalMs, errors)),
          },
          now,
        ),
      );
      return;
    }
    const threadId = task.threadId;
    await this.#in(task, async (tx, now) => {
      const done = await finish(
        tx,
        task,
        { state: "completed", resumedRunId: runId, statusMessage: statusMessage ?? null },
        now,
      );
      if (!done) return;
      await recordAudit(tx, {
        action: "mcp.task.completed",
        teamId: task.teamId,
        actor: SYSTEM,
        target: {
          taskRef: task.id,
          connectorId: task.connectorId,
          userId: task.userId,
          tool: task.piName,
          threadId,
          resumedRunId: runId,
        },
      });
    });
  }

  async #end(
    task: ClaimedTask,
    state: "failed" | "expired",
    failure: ConnectorTaskFailure,
    statusMessage?: string,
  ): Promise<void> {
    await this.#in(task, async (tx, now) => {
      const done = await finish(
        tx,
        task,
        {
          state,
          failure,
          ...(statusMessage === undefined ? {} : { statusMessage }),
        },
        now,
      );
      if (!done) return;
      await recordAudit(tx, {
        action: "mcp.task.failed",
        teamId: task.teamId,
        actor: SYSTEM,
        target: {
          taskRef: task.id,
          connectorId: task.connectorId,
          userId: task.userId,
          tool: task.piName,
          ...(task.threadId === null ? {} : { threadId: task.threadId }),
          failure,
        },
      });
      await notifyTaskEnded(tx, task, state);
    });
  }

  async #cancel(task: ClaimedTask, cause: CancelCause): Promise<void> {
    // Cooperative and best effort: the connector may still finish it. A transient failure is
    // retried like a poll; a connector or credential that is gone has nothing left to tell.
    const answer = task.connector.deleted
      ? "not_connected"
      : await this.#request(task, "tasks/cancel");
    if (answer !== "not_connected" && !answer.ok && answer.failure === "proxy_unavailable") {
      const errors = task.pollErrors + 1;
      if (errors < TASK_MAX_POLL_ERRORS) {
        await this.#in(task, (tx, now) =>
          reschedule(
            tx,
            task,
            {
              state: "cancelling",
              pollErrors: errors,
              nextPollAt: new Date(now.getTime() + backoffOf(task.pollIntervalMs, errors)),
            },
            now,
          ),
        );
        return;
      }
    }
    await this.#in(task, async (tx, now) => {
      const done =
        cause === "thread_deleted"
          ? (await drop(tx, task), true)
          : await finish(tx, task, { state: "cancelled" }, now);
      if (!done) return;
      await recordAudit(tx, {
        action: "mcp.task.cancelled",
        teamId: task.teamId,
        actor: SYSTEM,
        target: {
          taskRef: task.id,
          connectorId: task.connectorId,
          userId: task.userId,
          tool: task.piName,
          ...(task.threadId === null ? {} : { threadId: task.threadId }),
          cause,
        },
      });
    });
  }
}

/** Why the task is to be cancelled now, if it is. */
function cancelCauseOf(task: ClaimedTask): CancelCause | undefined {
  if (task.threadId === null) return "thread_deleted";
  if (task.state === "cancelling") return task.cancelCause ?? "member";
  if (task.runStatus === "cancelled") return "stopped";
  return undefined;
}

import { z } from "zod";
import { connectorTasks, withTeam, type KaijuDb } from "@kaiju/db";
import { CONNECTOR_TASK_MESSAGE_MAX, type ConnectorTaskState } from "@kaiju/protocol";
import { recordAudit } from "../../audit/record.js";
import { AppendError, appendRunEventsInTx } from "../../event-stream/append.js";
import { logger } from "../../logger.js";
import type { McpPrincipal } from "../decide-types.js";
import { openCallOf, runActive, ticketClaims } from "../progress.js";
import { pollIntervalOf, ttlOf } from "./limits.js";

/**
 * KOBE-987 (MCP-5, TK-1 "park and resume"): mcp-proxy's report that a connector answered an
 * allowed call with a task, `POST /internal/v1/mcp/connectors/{id}/tasks {ticket, task}`, under
 * the internal key, the calling sandbox's own token and the allow's progress ticket (KOBE-985).
 * The server stores the task for the background poller (`poller.ts`), puts a `tool.task` event on
 * the run's stream for the call's card (the one open call with the ticket's tool and input, as
 * progress does), and audits `mcp.task.created`. A run that was stopped meanwhile answers
 * `ended`: the proxy cancels the task upstream. A repeated report of the same task is stored
 * once.
 */
export const taskReportSchema = z.strictObject({
  ticket: z.string().min(1).max(4096),
  task: z.strictObject({
    task_id: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[\x21-\x7e]+$/),
    status: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
    status_message: z.string().max(CONNECTOR_TASK_MESSAGE_MAX).optional(),
    ttl_ms: z.number().int().nonnegative().nullable(),
    poll_interval_ms: z.number().int().nonnegative().optional(),
  }),
});
export type TaskReportBody = z.infer<typeof taskReportSchema>;

export type TaskReportOutcome = "stored" | "ended" | "ticket_invalid";

export interface TaskReportDeps {
  readonly db: KaijuDb;
  readonly key: Buffer;
  readonly now?: () => Date;
}

export async function reportTask(
  deps: TaskReportDeps,
  principal: McpPrincipal,
  connectorId: string,
  report: TaskReportBody,
): Promise<TaskReportOutcome> {
  const claims = ticketClaims(deps, principal, connectorId, report.ticket);
  if (!claims) {
    logger.warn({ sandboxId: principal.sandboxId, connectorId }, "mcp task: ticket refused");
    return "ticket_invalid";
  }
  const now = deps.now?.() ?? new Date();
  const { task } = report;
  // A task already finished at creation is fetched at once by the poller; only an open one keeps
  // the state the connector named.
  const state: ConnectorTaskState = task.status === "input_required" ? task.status : "working";
  try {
    return await withTeam(deps.db, claims.teamId, async (tx) => {
      if (!(await runActive(tx, claims))) return "ended";
      const toolCallId = await openCallOf(tx, claims);
      const [row] = await tx
        .insert(connectorTasks)
        .values({
          teamId: claims.teamId,
          threadId: claims.threadId,
          runId: claims.runId,
          toolCallId: toolCallId ?? null,
          userId: claims.userId,
          connectorId,
          tool: claims.tool,
          piName: claims.piName,
          taskId: task.task_id,
          state,
          statusMessage: task.status_message ?? null,
          pollIntervalMs: pollIntervalOf(task.poll_interval_ms),
          expiresAt: new Date(now.getTime() + ttlOf(task.ttl_ms)),
          // The first poll after the connector's interval; a finished one at once.
          nextPollAt:
            task.status === "working" || task.status === "input_required"
              ? new Date(now.getTime() + pollIntervalOf(task.poll_interval_ms))
              : now,
        })
        .onConflictDoNothing()
        .returning({ id: connectorTasks.id });
      if (!row) return "stored";
      if (toolCallId !== undefined) {
        await appendRunEventsInTx(tx, claims.teamId, claims.runId, [
          {
            type: "tool.task",
            payload: { tool_call_id: toolCallId, tool: claims.piName, task: row.id, state },
          },
        ]);
      }
      await recordAudit(tx, {
        action: "mcp.task.created",
        teamId: claims.teamId,
        actor: { kind: "user", id: claims.userId },
        target: {
          taskRef: row.id,
          connectorId,
          userId: claims.userId,
          tool: claims.piName,
          threadId: claims.threadId,
          runId: claims.runId,
        },
      });
      return "stored";
    });
  } catch (err) {
    if (err instanceof AppendError && err.code === "run_finished") return "ended";
    throw err;
  }
}

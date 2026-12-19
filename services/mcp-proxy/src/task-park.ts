import type { Logger } from "pino";
import type { PolicyServer, TaskReport } from "./server-client.js";
import { parseCreatedTask } from "./tasks.js";

/**
 * KOBE-987 (MCP-5, TK-1 "park and resume"): a connector answered a `tools/call` with a task. The
 * server stores it (team-scoped, RLS) and polls it in the background; the run ends its turn with
 * the tool card showing the task's status, and the result comes back into the conversation as a
 * new run when the task completes. Pi gets a plain tool result that says so. When the server could
 * not take the task (or the run was stopped meanwhile), the proxy cancels it upstream at once.
 */
export const PARKED_MESSAGE =
  "The connector's server is running this as a long-running task. Kaiju will post the task's " +
  "result in this conversation when it finishes, and you will continue from there. Do not call " +
  "this tool again for the same request: tell the person the task is running, then end your turn.";

export const TASK_NOT_TAKEN_MESSAGE =
  "The connector's server started a long-running task, but Kaiju could not keep track of it, so " +
  "it asked the server to cancel the task. Try again later.";

export const TASK_STOPPED_MESSAGE =
  "The run was stopped while the connector's server started a long-running task; Kaiju asked it to cancel the task.";

export const TASK_INVALID_MESSAGE =
  "The connector's server answered with a long-running task Kaiju could not read.";

export interface ParkInput {
  readonly server: PolicyServer;
  readonly token: string;
  readonly connectorId: string;
  readonly ticket: string;
  readonly result: Record<string, unknown>;
  /** Best effort `tasks/cancel` for the task, with the call's own credentials. */
  readonly cancel: (taskId: string) => Promise<void>;
  readonly log: Logger;
}

export type ParkOutcome =
  | { readonly ok: true; readonly text: string; readonly taskStatus: string }
  | { readonly ok: false; readonly reason: string; readonly text: string };

export async function parkTask(input: ParkInput): Promise<ParkOutcome> {
  const task = parseCreatedTask(input.result);
  if (task === undefined) {
    return { ok: false, reason: "task_invalid", text: TASK_INVALID_MESSAGE };
  }
  const report: TaskReport = {
    task_id: task.taskId,
    status: task.status,
    ...(task.statusMessage === undefined ? {} : { status_message: task.statusMessage }),
    ttl_ms: task.ttlMs,
    ...(task.pollIntervalMs === undefined ? {} : { poll_interval_ms: task.pollIntervalMs }),
  };
  const answer =
    input.server.reportTask === undefined
      ? "unavailable"
      : await input.server.reportTask(input.token, input.connectorId, input.ticket, report);
  if (answer === "stored") return { ok: true, text: PARKED_MESSAGE, taskStatus: task.status };
  // Nobody would ever poll it: ask the upstream to stop the work (cooperative, best effort).
  await input.cancel(task.taskId).catch((err: unknown) => {
    input.log.warn({ err, connectorId: input.connectorId }, "mcp: task cancel failed");
  });
  return answer === "ended"
    ? { ok: false, reason: "run_ended", text: TASK_STOPPED_MESSAGE }
    : { ok: false, reason: "task_not_stored", text: TASK_NOT_TAKEN_MESSAGE };
}

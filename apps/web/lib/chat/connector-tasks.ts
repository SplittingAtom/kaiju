import type { ConnectorTaskFailure, ConnectorTaskState } from "@kaiju/protocol";
import { apiRequest, type ApiResult } from "../api/client";

/**
 * Parked connector tasks (KOBE-987, MCP-5; the MCP Tasks extension): a connector answered a tool
 * call with a long-running task. The run ends its turn, Kaiju polls the task in the background,
 * and the card shows its state from the thread's list (`GET /v1/threads/{id}/connector-tasks`)
 * until the result comes back as a new message.
 */
export interface ConnectorTask {
  readonly id: string;
  readonly runId: string;
  readonly toolCallId: string | null;
  readonly connectorId: string;
  readonly connectorName: string;
  readonly tool: string;
  readonly state: ConnectorTaskState;
  readonly statusMessage: string | null;
  readonly failure: ConnectorTaskFailure | null;
  readonly resumedRunId: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly endedAt: string | null;
}

export function listConnectorTasks(
  threadId: string,
  teamId: string,
  fetchFn?: typeof fetch,
): Promise<ApiResult<{ readonly tasks: readonly ConnectorTask[] }>> {
  return apiRequest(`/v1/threads/${encodeURIComponent(threadId)}/connector-tasks`, {
    teamId,
    ...(fetchFn ? { fetchFn } : {}),
  });
}

export function cancelConnectorTask(
  threadId: string,
  taskId: string,
  teamId: string,
  fetchFn?: typeof fetch,
): Promise<ApiResult<{ readonly state: "cancelling" }>> {
  return apiRequest(
    `/v1/threads/${encodeURIComponent(threadId)}/connector-tasks/${encodeURIComponent(taskId)}/cancel`,
    { method: "POST", teamId, ...(fetchFn ? { fetchFn } : {}) },
  );
}

export const isOpenTask = (state: ConnectorTaskState): boolean =>
  state === "working" || state === "input_required" || state === "cancelling";

/** The card's one line for a task (the guide's wording). */
export function taskLine(task: Pick<ConnectorTask, "state" | "failure">): string {
  switch (task.state) {
    case "working":
      return "Running as a long task. The conversation continues here when it finishes.";
    case "input_required":
      return "Waiting for input the connector asked for. Kaiju can't answer it yet.";
    case "cancelling":
      return "Stopping the task…";
    case "completed":
      return "Finished. Its result was posted below.";
    case "cancelled":
      return "Stopped.";
    case "expired":
      return "Expired before it finished.";
    case "failed":
      switch (task.failure) {
        case "not_connected":
          return "Failed: the connection to the connector is gone.";
        case "resume_failed":
          return "Finished, but its result could not be posted.";
        case "upstream_failed":
          return "Failed: Kaiju could not reach the connector to check on it.";
        default:
          return "Failed.";
      }
  }
}

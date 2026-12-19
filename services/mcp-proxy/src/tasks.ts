import { isObject } from "./upstream-wire.js";

/**
 * The MCP Tasks extension (KOBE-987, MCP-5; `io.modelcontextprotocol/tasks`, SEP-2663; spike
 * KOBE-990 D-6: the extension only, modern era only, no 2025-11-25 core tasks). A connector may
 * answer a `tools/call` with `resultType: "task"`: a durable handle the client polls with
 * `tasks/get` and may stop with `tasks/cancel`. The proxy declares the extension only on the tool
 * calls the server's allow says it can park (`tasks: true`) and on the server's own `tasks/*`
 * requests. Everything here bounds what the upstream sent before it goes anywhere.
 */
export const TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks";

export const TASK_STATUSES = [
  "working",
  "input_required",
  "completed",
  "failed",
  "cancelled",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Longest task id and status message passed on (longer ones: refused / cut). */
export const TASK_ID_MAX = 256;
export const TASK_MESSAGE_MAX = 500;
const TASK_ID = /^[\x21-\x7e]+$/;

export interface CreatedTask {
  readonly taskId: string;
  readonly status: TaskStatus;
  readonly statusMessage?: string;
  /** The upstream keeps the task this long after creation; null: no limit given. */
  readonly ttlMs: number | null;
  readonly pollIntervalMs?: number;
}

export interface TaskState {
  readonly status: TaskStatus;
  readonly statusMessage?: string;
  readonly pollIntervalMs?: number;
  /** `completed` only: what the `tools/call` would have returned. */
  readonly result?: Record<string, unknown>;
  /** `failed` only: the JSON-RPC error (message cut to 1000 characters). */
  readonly error?: { readonly code: number; readonly message: string };
}

const isStatus = (v: unknown): v is TaskStatus =>
  typeof v === "string" && (TASK_STATUSES as readonly string[]).includes(v);

const nonNegative = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;

function message(v: unknown): { statusMessage?: string } {
  return typeof v === "string" && v !== "" ? { statusMessage: v.slice(0, TASK_MESSAGE_MAX) } : {};
}

function interval(v: unknown): { pollIntervalMs?: number } {
  const n = nonNegative(v);
  return n === undefined ? {} : { pollIntervalMs: n };
}

/** Whether a `tools/call` result is a task handle (not yet whether it is a valid one). */
export const isTaskResult = (result: Record<string, unknown>): boolean =>
  result.resultType === "task";

/** A `CreateTaskResult`, bounded; undefined when it is not a usable one. */
export function parseCreatedTask(result: Record<string, unknown>): CreatedTask | undefined {
  if (!isTaskResult(result)) return undefined;
  const { taskId, status } = result;
  if (typeof taskId !== "string" || taskId.length > TASK_ID_MAX || !TASK_ID.test(taskId)) {
    return undefined;
  }
  if (!isStatus(status)) return undefined;
  return {
    taskId,
    status,
    ...message(result.statusMessage),
    ttlMs: nonNegative(result.ttlMs) ?? null,
    ...interval(result.pollIntervalMs),
  };
}

/** A `tasks/get` result, bounded; undefined when it is not a usable one. */
export function parseTaskState(result: Record<string, unknown>): TaskState | undefined {
  const { status } = result;
  if (!isStatus(status)) return undefined;
  const base = { status, ...message(result.statusMessage), ...interval(result.pollIntervalMs) };
  if (status === "completed") {
    return isObject(result.result) ? { ...base, result: result.result } : undefined;
  }
  if (status === "failed") {
    const error = isObject(result.error) ? result.error : {};
    const code =
      typeof error.code === "number" && Number.isSafeInteger(error.code) ? error.code : -32603;
    const text = typeof error.message === "string" ? error.message.slice(0, 1000) : "";
    return { ...base, error: { code, message: text } };
  }
  return base;
}

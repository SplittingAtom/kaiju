import { kaijuMetrics } from "@kaiju/telemetry";

/**
 * The steps of sending a message, `POST /v1/threads/:id/messages` (KOBE-1085), each one
 * `kaiju_send_step_duration_seconds{step}`; together they add up to the route's latency.
 *
 * - `auth`: the middleware in front of the handler (session, Workspace, permission, eval guard).
 * - `gate`: the member's run limit and a Workbench test chat's draft check.
 * - `prepare`: app context, the viewed file and staged uploads, before the transaction.
 * - `lock`: opening the transaction (team scope, viewer) and locking the thread.
 * - `policy`: mentions, skill, account and budget, parent entry, queue length, approval floor.
 * - `insert`: the queued run, its attachments, the thread's touch and queue release.
 * - `wake`: promoting the thread's queue: the run's start plan, or its place in the queue.
 * - `commit`: the transaction's COMMIT.
 * - `dispatch`: handing a started run to the sandbox router (the synchronous part; the sandbox's
 *   own wake runs after the response, in `kaiju_sandbox_wake_duration_seconds`).
 * - `reply`: from the result to the response.
 */
export const SEND_STEPS = [
  "auth",
  "gate",
  "prepare",
  "lock",
  "policy",
  "insert",
  "wake",
  "commit",
  "dispatch",
  "reply",
] as const;

export type SendStep = (typeof SEND_STEPS)[number];

/** Marks the end of each step; the time since the previous mark is that step's duration. */
export interface SendSteps {
  /** Records the time since the previous mark as `step` and starts the next step. */
  mark(step: SendStep): void;
}

/** A timer that records nothing: for submits that are not a member's send (schedules, tools). */
export const NO_SEND_STEPS: SendSteps = { mark: () => {} };

/**
 * A step timer starting at `startedAt` (`process.hrtime.bigint()`, the request's arrival when
 * known). A step that throws is not recorded: the histogram holds completed steps only.
 */
export function sendSteps(
  startedAt: bigint = process.hrtime.bigint(),
  now: () => bigint = () => process.hrtime.bigint(),
): SendSteps {
  let last = startedAt;
  return {
    mark(step) {
      const at = now();
      kaijuMetrics.sendStepDuration.observe({ step }, Math.max(0, Number(at - last) / 1e9));
      last = at;
    },
  };
}

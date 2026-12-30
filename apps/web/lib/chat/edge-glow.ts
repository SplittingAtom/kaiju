/**
 * The chat window's edge glow (KOBE-840, Chris 2026-11-25): gold while the conversation is stopped
 * waiting for the member, red after a run failed. Pure; `components/chat/edge-glow.tsx` renders
 * it. The glow is never the only cue: each state keeps its own words on screen (the steering
 * panel's "Waiting for your approval", the header's "Interrupted", the panel's "Queue paused.",
 * the "The run failed: …" notice).
 */
import { isInterrupted, queuedMessages, runPhase } from "./steering";
import { currentRunId, isThreadRunning, type ThreadState } from "./thread-state";

export type EdgeGlow = "waiting" | "error";

/** Why the conversation waits for the member; null when it doesn't. */
export type WaitingReason = "approval" | "question" | "interrupted" | "queue-paused";

/**
 * What the run is blocked on, from the member's side. Kaiju runs have no other ask-the-member
 * state: a tool call needing an approval (D18; Git approvals are approvals too) holds the run in
 * `waiting_approval`; an interrupted run waits for Retry or Continue; a paused queue (after Stop)
 * waits for Resume or a new message. A file-edit proposal does not hold the run (its tool answers
 * `awaiting_user` and the run goes on), so it is not here.
 */
export function waitingReason(state: ThreadState): WaitingReason | null {
  const phase = runPhase(state, false)?.kind;
  if (phase === "approval" || phase === "question") return phase;
  if (currentRunId(state) !== undefined) return null;
  if (isInterrupted(state)) return "interrupted";
  if (state.queuePaused && queuedMessages(state).length > 0) return "queue-paused";
  return null;
}

/**
 * The id of the failed run's notice (`run-notices.tsx`, closable per event, KOBE-468), while the
 * failure is the last thing on screen: no run holds the thread and nothing is being sent.
 */
export function failedNoticeId(state: ThreadState): string | null {
  const terminal = state.live?.terminal;
  if (terminal?.type !== "run.failed") return null;
  if (state.sending !== undefined || currentRunId(state) !== undefined) return null;
  return `${terminal.run_id}:${terminal.seq}`;
}

/** A conversation on screen the member can act on: loaded, theirs to answer, not in Trash. */
function actionable(state: ThreadState): boolean {
  if (state.threadId === null || state.phase !== "ready") return false;
  return state.summary?.readOnly !== true && state.summary?.deletedAt == null;
}

/**
 * The glow for the conversation on screen, for a member who can act on it (a shared reader and a
 * conversation in Trash get none). Gold until the member responds (the approval is decided, the
 * run retried or continued, the queue resumed); red after a failed run until the next message is
 * sent or the failure's notice is closed (`closed`).
 */
export function edgeGlow(
  state: ThreadState,
  closed: (noticeId: string) => boolean,
): EdgeGlow | null {
  if (!actionable(state)) return null;
  if (waitingReason(state) !== null) return "waiting";
  const failed = failedNoticeId(state);
  return failed !== null && !closed(failed) ? "error" : null;
}

/**
 * The collapsed conversation's strip (KOBE-913, Chris 2026-12-06): steady green while a run is in
 * progress, pulsing green while it waits for the member, flashing red after a failure. Green, not
 * the expanded edge's gold, as Chris asked; the same states and the same end for red (the next
 * send, or the failure's notice closed). Never colour alone: `text` shows on the strip and `name`
 * is its accessible name.
 */
export type StripGlow = "running" | "waiting" | "error";

export interface StripStatus {
  readonly glow: StripGlow;
  /** The strip's visible word. */
  readonly text: string;
  /** The strip's accessible name. */
  readonly name: string;
  /** For red: the failed run's notice, so the flash runs once per failure. */
  readonly noticeId?: string;
}

const COLLAPSED = "Conversation collapsed";

const WAITING: Readonly<Record<WaitingReason, { text: string; why: string }>> = {
  approval: { text: "Approval", why: "waiting for your approval" },
  question: { text: "Question", why: "waiting for your answer" },
  interrupted: { text: "Interrupted", why: "interrupted, waiting for Retry or Continue" },
  "queue-paused": { text: "Queue paused", why: "the queue is paused" },
};

/**
 * The strip's state for the conversation on screen; null when there is nothing to show. `label`
 * starts the accessible name (a split pane's strip names its conversation, KOBE-918).
 */
export function stripStatus(
  state: ThreadState,
  closed: (noticeId: string) => boolean,
  label: string = COLLAPSED,
): StripStatus | null {
  if (!actionable(state)) return null;
  const reason = waitingReason(state);
  if (reason !== null) {
    const { text, why } = WAITING[reason];
    return { glow: "waiting", text, name: `${label}: ${why}` };
  }
  if (isThreadRunning(state) || state.sending !== undefined) {
    return { glow: "running", text: "Running", name: `${label}: the agent is working` };
  }
  const failed = failedNoticeId(state);
  if (failed === null || closed(failed)) return null;
  return { glow: "error", text: "Failed", name: `${label}: the run failed`, noticeId: failed };
}

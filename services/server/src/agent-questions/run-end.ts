import type { KaijuTx } from "@kaiju/db";
import { appendRunEventsInTx } from "../event-stream/append.js";
import { lockPendingOfRun, resolveQuestionRow } from "./store.js";

/**
 * KOBE-1169 (§5 step 6): a run that ends (Stop, failure, sandbox lost, budget) cancels its pending
 * question (`cancelled`, by `run_ended`): `ask.resolved` before the run's terminal event, so the
 * card stops waiting ("The run ended before you answered"), and the hint wakes the held poll, which
 * then answers `run_not_active` (the tool gets no result: Pi aborts the call). The caller holds the
 * thread and run locks and calls this while the run is still active. Returns how many it cancelled.
 */
export async function cancelRunQuestionsInTx(
  tx: KaijuTx,
  teamId: string,
  runId: string,
): Promise<number> {
  // One indexed statement when the run never asked (the common case).
  const row = await lockPendingOfRun(tx, teamId, runId);
  if (row === undefined) return 0;
  const { event } = await resolveQuestionRow(tx, row, { status: "cancelled" });
  await appendRunEventsInTx(tx, teamId, runId, [event]);
  return 1;
}

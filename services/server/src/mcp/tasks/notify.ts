import { sql, type KaijuTx } from "@kaiju/db";
import type { ClaimedTask } from "./store.js";

/**
 * The in-app notice of a parked connector task that failed or expired (KOBE-1024, TK-2). The
 * agent is not woken: no run, no tokens. Written in the transaction of the leased state change
 * that ends the task (`finish` returned true for this lease holder), and unique per task and kind
 * (`notifications_connector_task_uniq`), so a retry or another replica writes nothing more. The
 * row holds ids only; the connector's name and the stored reason are read when it is listed.
 * Nothing when the conversation or its owner is gone (the task is then being dropped).
 */
export async function notifyTaskEnded(
  tx: KaijuTx,
  task: ClaimedTask,
  state: "failed" | "expired",
): Promise<void> {
  if (task.threadId === null || task.ownerUserId === null) return;
  await tx.execute(sql`
    INSERT INTO notifications (team_id, user_id, kind, thread_id, connector_task_id)
    VALUES (${task.teamId}, ${task.ownerUserId}, ${`mcp.task.${state}`}, ${task.threadId},
            ${task.id})
    ON CONFLICT DO NOTHING`);
}

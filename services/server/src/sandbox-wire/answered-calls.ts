import { policyAnsweredCalls, withTeam, type KaijuDb } from "@kaiju/db";

/**
 * Claims (run, tool call id) for a single-use allowance (KOBE-1094, review CR-4): true the first
 * time the server answers that call in the run, false when it was answered before. The row
 * outlives the connection's bounded in-memory allowances, so neither eviction nor a reconnect
 * re-opens a used call. Runs inside the team's RLS (`withTeam`); the row goes with its run.
 */
export async function claimAnsweredCall(
  db: KaijuDb,
  teamId: string,
  runId: string,
  toolCallId: string,
): Promise<boolean> {
  const inserted = await withTeam(db, teamId, (tx) =>
    tx
      .insert(policyAnsweredCalls)
      .values({ teamId, runId, toolCallId })
      .onConflictDoNothing()
      .returning({ runId: policyAnsweredCalls.runId }),
  );
  return inserted.length === 1;
}

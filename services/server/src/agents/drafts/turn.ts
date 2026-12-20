import { isActiveRunStatus, type RunStatus } from "@kaiju/protocol";
import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import type { AgentRecord } from "../store.js";

/**
 * The agent turn holding a draft (KOBE-1030, Agent builder 5.2). `builder_run_id` names the run
 * whose agent changed the draft; while that run is active, member edits are held and applied when
 * it ends. Runs are a team table, so the run is read in its own team (`builderTeamId`: the agent's
 * team, or for a personal or gallery draft the team the turn ran in), before the caller opens the
 * draft's own transaction. A purged or ended run holds nothing.
 */

export interface TurnState {
  /** The run named on the agent row (null: no turn ever held it, or the hold was released). */
  readonly runId: string | null;
  /** Whether that run is still active. */
  readonly active: boolean;
}

export const NO_TURN: TurnState = { runId: null, active: false };

/** Whether `runId` of `teamId` is active, read in the caller's `withTeam(teamId)` transaction. */
export async function runActiveIn(tx: KaijuTx, teamId: string, runId: string): Promise<boolean> {
  const res = await tx.execute<{ status: RunStatus }>(
    sql`SELECT status FROM runs WHERE team_id = ${teamId} AND id = ${runId}`,
  );
  const status = res.rows[0]?.status;
  return status !== undefined && isActiveRunStatus(status);
}

/** The turn holding `agent`'s draft now. Call outside any transaction. */
export async function turnState(
  db: KaijuDb,
  agent: Pick<AgentRecord, "builderRunId" | "builderTeamId">,
): Promise<TurnState> {
  const { builderRunId: runId, builderTeamId: teamId } = agent;
  if (runId === null || teamId === null) return NO_TURN;
  return { runId, active: await withTeam(db, teamId, (tx) => runActiveIn(tx, teamId, runId)) };
}

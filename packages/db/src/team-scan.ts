import { asc, sql } from "drizzle-orm";
import type { KaijuDb, KaijuTx } from "./client.js";
import { teams, type TeamState } from "./schema/index.js";
import { TEAM_ID_SETTING, USER_ID_SETTING } from "./settings.js";
import { teamStateIn } from "./team-states.js";

export interface ScannedTeam {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  /** The Site's Registry team (KOBE-330): a dedicated team, not a working team. */
  readonly registry: boolean;
  /** The Workspace's state (KOBE-788); only the states the caller asked for are visited. */
  readonly state: TeamState;
}

/**
 * Visits every team in one transaction, setting `kobe.team_id` transaction-locally for each, so a
 * per-user question ("which teams am I in?", "which teams invited me?") can be answered while team
 * tables stay behind their one canonical RLS policy (no bypass, no SECURITY DEFINER). Teams are
 * visited by name; `visit` returns a result to keep or undefined. Cost: one query per team.
 * `states` names the Workspace states visited (KOBE-789): there is no default, so every caller
 * decides whether a Workspace in deletion counts (`WORKING_TEAM_STATES`, `VISIBLE_TEAM_STATES`,
 * `LIVE_TEAM_STATES` in `team-states.ts`). Refused inside a team transaction or a `withUser()`
 * scope (KOBE-1098), as withTeam() and withUser() refuse each other. An
 * accepted exception to "only withTeam() sets the team" (KOBE-697, CLAUDE.md; team-setters.test.ts).
 */
export async function scanTeams<T>(
  db: KaijuDb,
  caller: string,
  states: readonly TeamState[],
  visit: (tx: KaijuTx, team: ScannedTeam) => Promise<T | undefined>,
): Promise<T[]> {
  return db.transaction(async (tx) => {
    const current = await tx.execute<{ team: string | null; member: string | null }>(
      sql`SELECT NULLIF(current_setting(${TEAM_ID_SETTING}, true), '') AS team,
                 NULLIF(current_setting(${USER_ID_SETTING}, true), '') AS member`,
    );
    if (current.rows[0]?.team) {
      throw new Error(`${caller}: cannot run inside a team transaction`);
    }
    if (current.rows[0]?.member) {
      throw new Error(`${caller}: cannot run inside a user transaction`);
    }
    const all = await tx
      .select({
        id: teams.id,
        slug: teams.slug,
        name: teams.name,
        registry: teams.registry,
        state: teams.state,
      })
      .from(teams)
      .where(teamStateIn(states))
      .orderBy(asc(teams.name), asc(teams.slug));
    const results: T[] = [];
    for (const team of all) {
      await tx.execute(sql`SELECT set_config(${TEAM_ID_SETTING}, ${team.id}, true)`);
      const result = await visit(tx, team);
      if (result !== undefined) results.push(result);
    }
    // Savepoints keep transaction-local settings; clear it so nothing downstream inherits a team.
    await tx.execute(sql`SELECT set_config(${TEAM_ID_SETTING}, '', true)`);
    return results;
  });
}

import { sql } from "drizzle-orm";
import { z } from "zod";
import type { KaijuDb, KaijuTx } from "./client.js";
import { TEAM_ID_SETTING, USER_ID_SETTING } from "./settings.js";

const teamIdSchema = z.uuid({ error: "team id must be a UUID" });

/**
 * Runs `fn` in a transaction scoped to one team: `set_config(kobe.team_id, id, true)` is the
 * parameterizable form of `SET LOCAL`, so the setting ends with the transaction and never leaks to
 * the next user of a pooled connection. RLS policies read it; outside withTeam they match nothing.
 */
export async function withTeam<T>(
  db: KaijuDb,
  teamId: string,
  fn: (tx: KaijuTx) => Promise<T>,
): Promise<T> {
  const parsed = teamIdSchema.safeParse(teamId);
  if (!parsed.success) {
    throw new Error(
      `withTeam: invalid team id ${JSON.stringify(teamId.slice(0, 64))} (must be a UUID)`,
    );
  }
  return db.transaction(async (tx) => {
    // A transaction-local setting survives RELEASE SAVEPOINT, so a nested withTeam would silently
    // switch the outer transaction to another team. Refuse instead.
    // A member's user-scoped rows (KOBE-934, withUser) never share a transaction with a team.
    //
    // Check and set are one round trip (KOBE-1090), ordered by data, not by the select list: the
    // MATERIALIZED CTE (never inlined) stores the settings as they were, and CASE calls the volatile
    // set_config only once that stored row shows no scope. So `team` and `member` are the values
    // from before the set, and a refused call sets nothing.
    const scope = await tx.execute<{
      team: string | null;
      member: string | null;
      entered: string | null;
    }>(
      sql`WITH scope AS MATERIALIZED (
            SELECT NULLIF(current_setting(${TEAM_ID_SETTING}, true), '') AS team,
                   NULLIF(current_setting(${USER_ID_SETTING}, true), '') AS member
          )
          SELECT team, member,
                 CASE WHEN team IS NULL AND member IS NULL
                      THEN set_config(${TEAM_ID_SETTING}, ${parsed.data}, true) END AS entered
            FROM scope`,
    );
    const row = scope.rows[0];
    if (row?.team) throw new Error("withTeam: nested withTeam is not allowed");
    if (row?.member) throw new Error("withTeam: not allowed while a user scope is set");
    // Fail closed: `fn` runs only once Postgres confirms this team is the one in force.
    if (row?.entered !== parsed.data) throw new Error("withTeam: the team was not set");
    return fn(tx);
  });
}

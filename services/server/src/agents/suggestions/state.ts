import {
  AGENT_SUGGESTION_INTERVAL_DAYS,
  sql,
  withUser,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";

/**
 * The member's own agent-suggestion state (KOBE-1036 throttle and opt-out): `agent_suggestion_state`
 * is a user table (KOBE-1097, review CR-7), so every read and write here runs inside `withUser()`
 * with the acting member's own id, and RLS hides every other member's row. Kept apart from the
 * Workspace reads of `service.ts` because `withUser()` and `withTeam()` never nest.
 */

export interface SuggestionState {
  readonly optedOut: boolean;
  /** Offered in the last {@link AGENT_SUGGESTION_INTERVAL_DAYS} days, in any Workspace. */
  readonly recent: boolean;
}

interface StateRow extends Record<string, unknown> {
  opted_out: boolean;
  recent: boolean;
}

const NONE: SuggestionState = { optedOut: false, recent: false };

async function selectState(tx: KaijuTx, userId: string, lock: boolean): Promise<SuggestionState> {
  const res = await tx.execute<StateRow>(sql`
    SELECT opted_out_at IS NOT NULL AS opted_out,
           (last_offered_at IS NOT NULL
             AND last_offered_at > now() - make_interval(days => ${AGENT_SUGGESTION_INTERVAL_DAYS}))
             AS recent
      FROM agent_suggestion_state WHERE user_id = ${userId} ${lock ? sql`FOR UPDATE` : sql``}`);
  const row = res.rows[0];
  return row === undefined ? NONE : { optedOut: row.opted_out, recent: row.recent };
}

/**
 * A per-member lock held to the end of the transaction (the row may not exist yet, so a row lock
 * alone would not do): one offer per interval, even racing.
 */
async function lockMember(tx: KaijuTx, userId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kaiju.agent-suggestion:${userId}`}, 0))`,
  );
}

/** The member's state without a lock (the early check before any Workspace read). */
export function readState(db: KaijuDb, userId: string): Promise<SuggestionState> {
  return withUser(db, userId, (tx) => selectState(tx, userId, false));
}

export type ClaimResult = "claimed" | "opted_out" | "offered_recently";

/**
 * Records an offer for the member unless they turned suggestions off or were offered one in the
 * interval meanwhile, under the per-member lock: of two racing checks only one claims.
 */
export function claimOffer(db: KaijuDb, userId: string): Promise<ClaimResult> {
  return withUser(db, userId, async (tx): Promise<ClaimResult> => {
    await lockMember(tx, userId);
    const state = await selectState(tx, userId, true);
    if (state.optedOut) return "opted_out";
    if (state.recent) return "offered_recently";
    await tx.execute(sql`
      INSERT INTO agent_suggestion_state (user_id, last_offered_at, updated_at)
      VALUES (${userId}, now(), now())
      ON CONFLICT (user_id) DO UPDATE SET last_offered_at = now(), updated_at = now()`);
    return "claimed";
  });
}

/**
 * The member answers an offer: false when they were never offered one. **Don't suggest again**
 * (`optOut`) turns suggestions off.
 */
export function recordAnswer(db: KaijuDb, userId: string, optOut: boolean): Promise<boolean> {
  return withUser(db, userId, async (tx) => {
    const offered = await tx.execute<{ n: number }>(sql`
      SELECT 1 AS n FROM agent_suggestion_state
       WHERE user_id = ${userId} AND last_offered_at IS NOT NULL FOR UPDATE`);
    if (offered.rows.length === 0) return false;
    if (optOut)
      await tx.execute(sql`
        UPDATE agent_suggestion_state SET opted_out_at = now(), updated_at = now()
         WHERE user_id = ${userId}`);
    return true;
  });
}

/** Sets the My memory switch; returns whether it changed. */
export function writeSetting(db: KaijuDb, userId: string, enabled: boolean): Promise<boolean> {
  return withUser(db, userId, async (tx) => {
    await lockMember(tx, userId);
    const before = await selectState(tx, userId, true);
    await tx.execute(sql`
      INSERT INTO agent_suggestion_state (user_id, opted_out_at, updated_at)
      VALUES (${userId}, ${enabled ? null : sql`now()`}, now())
      ON CONFLICT (user_id) DO UPDATE
        SET opted_out_at = ${
          enabled ? null : sql`COALESCE(agent_suggestion_state.opted_out_at, now())`
        },
            updated_at = now()`);
    return before.optedOut === enabled;
  });
}

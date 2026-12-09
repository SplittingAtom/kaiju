import { sql } from "drizzle-orm";
import { z } from "zod";
import type { KaijuDb, KaijuTx } from "./client.js";
import { TEAM_ID_SETTING, USER_ID_SETTING } from "./settings.js";

const userIdSchema = z.uuid({ error: "user id must be a UUID" });

/**
 * Runs `fn` in a transaction scoped to one member's own user-scoped rows (KOBE-934; CLAUDE.md
 * non-negotiables, user-approved 2026-12-09): `set_config(kaiju.user_id, id, true)`, so the
 * setting ends with the transaction and never leaks to the next user of a pooled connection. The
 * `user_isolation` policies read it; outside withUser they match nothing.
 *
 * Kept apart from team scope on purpose: it refuses inside a transaction that already has a team
 * or a user set (a nested call would leave the setting for the rest of the outer transaction), and
 * `withTeam()` inside it fails the same way. Callers pass the acting member's own id (or, for a
 * lifecycle job, its target's); `user-setters.test.ts` lists every file allowed to call it.
 */
export async function withUser<T>(
  db: KaijuDb,
  userId: string,
  fn: (tx: KaijuTx) => Promise<T>,
): Promise<T> {
  const parsed = userIdSchema.safeParse(userId);
  if (!parsed.success) {
    throw new Error(
      `withUser: invalid user id ${JSON.stringify(userId.slice(0, 64))} (must be a UUID)`,
    );
  }
  return db.transaction(async (tx) => {
    const current = await tx.execute<{ team: string | null; member: string | null }>(
      sql`SELECT NULLIF(current_setting(${TEAM_ID_SETTING}, true), '') AS team,
                 NULLIF(current_setting(${USER_ID_SETTING}, true), '') AS member`,
    );
    if (current.rows[0]?.team) throw new Error("withUser: not allowed inside withTeam");
    if (current.rows[0]?.member) throw new Error("withUser: nested withUser is not allowed");
    await tx.execute(sql`SELECT set_config(${USER_ID_SETTING}, ${parsed.data}, true)`);
    return fn(tx);
  });
}

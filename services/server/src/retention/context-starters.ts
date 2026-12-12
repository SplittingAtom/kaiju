import { SYSTEM_ACTOR, sql, withTeam, type KaijuDb } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";

/**
 * Context-aware starters retention (KOBE-1001, spec docs/specs/smart-starters.md 7.3 "Retention
 * and deletion"): cached answers past their 24 h expiry are ignored at once and deleted by the
 * nightly retention pass in bounded batches, one team transaction each, audited with a count only
 * (`retention.context_starters_purged`). The rows hold generated chip text and a hash, no member
 * content, so legal holds do not keep them.
 */
const BATCH = 500;

export interface ContextStarterPurgeCounts {
  readonly cached: number;
}

export const NO_CONTEXT_STARTER_PURGE: ContextStarterPurgeCounts = { cached: 0 };

export async function purgeExpiredContextStarters(
  db: KaijuDb,
  teamId: string,
  options: { readonly stop?: () => boolean } = {},
): Promise<ContextStarterPurgeCounts> {
  let cached = 0;
  for (;;) {
    if (options.stop?.()) break;
    const deleted = await withTeam(db, teamId, async (tx) => {
      const res = await tx.execute(sql`
        DELETE FROM context_starter_cache d
         WHERE d.team_id = ${teamId} AND (d.user_id, d.cache_key) IN (
           SELECT k.user_id, k.cache_key FROM context_starter_cache k
            WHERE k.team_id = ${teamId} AND k.expires_at <= now()
            ORDER BY k.expires_at LIMIT ${BATCH})`);
      const n = res.rowCount ?? 0;
      if (n > 0) {
        await recordAudit(tx, {
          action: "retention.context_starters_purged",
          actor: SYSTEM_ACTOR,
          teamId,
          target: { cached: n },
        });
      }
      return n;
    });
    cached += deleted;
    if (deleted < BATCH) break;
  }
  return { cached };
}

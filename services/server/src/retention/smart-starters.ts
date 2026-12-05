import { SYSTEM_ACTOR, sql, withTeam, type KaijuDb } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";

/**
 * Smart Starters retention (KOBE-893, spec docs/specs/smart-starters.md §3). Generated starters
 * the job has not produced again for {@link SMART_STARTER_STALE_DAYS} days (the window, SSD3) and
 * popular resource rows not recomputed for as long are deleted by the nightly retention pass:
 * they are left over from a Workspace that stopped refreshing (switched off, or the Site forbids
 * the feature). An admin's own starters stay. Bounded batches, one team transaction each, audited
 * with counts only (`retention.smart_starters_purged`). The rows name no member and hold no
 * conversation content, so legal holds do not keep them.
 */

export const SMART_STARTER_STALE_DAYS = 30;
const BATCH = 500;

export interface SmartStarterPurgeCounts {
  readonly starters: number;
  readonly resources: number;
}

export const NO_SMART_STARTER_PURGE: SmartStarterPurgeCounts = { starters: 0, resources: 0 };

export async function purgeStaleSmartStarters(
  db: KaijuDb,
  teamId: string,
  options: { readonly stop?: () => boolean } = {},
): Promise<SmartStarterPurgeCounts> {
  let starters = 0;
  let resources = 0;
  for (;;) {
    if (options.stop?.()) break;
    const batch = await withTeam(db, teamId, async (tx) => {
      const s = await tx.execute(sql`
        DELETE FROM smart_starters d
         WHERE d.team_id = ${teamId} AND d.id IN (
           SELECT k.id FROM smart_starters k
            WHERE k.team_id = ${teamId} AND k.origin = 'generated'
              AND k.generated_at < now() - make_interval(days => ${SMART_STARTER_STALE_DAYS})
            ORDER BY k.generated_at LIMIT ${BATCH})`);
      const r = await tx.execute(sql`
        DELETE FROM smart_starter_resources d
         WHERE d.team_id = ${teamId} AND d.id IN (
           SELECT k.id FROM smart_starter_resources k
            WHERE k.team_id = ${teamId}
              AND k.computed_at < now() - make_interval(days => ${SMART_STARTER_STALE_DAYS})
            ORDER BY k.computed_at LIMIT ${BATCH})`);
      const counts = { starters: s.rowCount ?? 0, resources: r.rowCount ?? 0 };
      if (counts.starters + counts.resources > 0) {
        await recordAudit(tx, {
          action: "retention.smart_starters_purged",
          actor: SYSTEM_ACTOR,
          teamId,
          target: counts,
        });
      }
      return counts;
    });
    starters += batch.starters;
    resources += batch.resources;
    if (batch.starters < BATCH && batch.resources < BATCH) break;
  }
  return { starters, resources };
}

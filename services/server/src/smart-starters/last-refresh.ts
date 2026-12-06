import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { z } from "zod";
import type { RefreshFailure, RefreshOutcome, RefreshTrigger } from "./refresh.js";

/**
 * The outcome of the Workspace's last Smart Starters refresh that ran (KOBE-896, SS-D), for the
 * admin's "Last refreshed" line in Team console › Smart Starters: when it started and finished,
 * how it was started, whether it wrote new starters and, if not, why. Kept in `teams.settings`
 * (jsonb, no migration) under {@link TEAM_SMART_STARTERS_LAST_REFRESH}. A refresh that did not run
 * (another one held the lease, or the feature is off) leaves it as it was. Codes and counts only,
 * never wording.
 */
export const TEAM_SMART_STARTERS_LAST_REFRESH = "smart_starters_last_refresh";

const FAILURES = [
  "inactive",
  "busy",
  "no_carrier",
  "no_model",
  "budget",
  "unavailable",
  "call_failed",
  "unreadable_reply",
] as const satisfies readonly RefreshFailure[];

export const lastRefreshSchema = z.object({
  trigger: z.enum(["nightly", "on_demand"]),
  started_at: z.iso.datetime(),
  finished_at: z.iso.datetime(),
  ok: z.boolean(),
  /** Why it wrote nothing (failed refreshes only). */
  reason: z.enum(FAILURES).optional(),
  /** Starters written and resource rows counted (successful refreshes only). */
  starters: z.number().int().min(0).optional(),
  resources: z.number().int().min(0).optional(),
});

export type LastRefresh = z.infer<typeof lastRefreshSchema>;

export function lastRefreshOf(
  outcome: RefreshOutcome,
  trigger: RefreshTrigger,
  startedAt: Date,
  finishedAt: Date,
): LastRefresh {
  const base = {
    trigger,
    started_at: startedAt.toISOString(),
    finished_at: finishedAt.toISOString(),
  };
  return outcome.ok
    ? { ...base, ok: true, starters: outcome.starters, resources: outcome.resources }
    : { ...base, ok: false, reason: outcome.reason };
}

const SETTINGS_OBJECT = sql`CASE WHEN jsonb_typeof(settings) = 'object' THEN settings ELSE '{}'::jsonb END`;

export async function recordLastRefresh(
  db: KaijuDb,
  teamId: string,
  last: LastRefresh,
): Promise<void> {
  await withTeam(db, teamId, async (tx) => {
    await tx.execute(sql`
      UPDATE teams
         SET settings = jsonb_set(${SETTINGS_OBJECT},
                                  ${`{${TEAM_SMART_STARTERS_LAST_REFRESH}}`}::text[],
                                  ${JSON.stringify(last)}::jsonb)
       WHERE id = ${teamId}`);
  });
}

/** The last refresh that ran, or null (never ran, or an unreadable value). */
export async function readLastRefresh(
  tx: Pick<KaijuTx, "execute">,
  teamId: string,
): Promise<LastRefresh | null> {
  const res = await tx.execute<{ last: unknown }>(sql`
    SELECT CASE WHEN jsonb_typeof(settings) = 'object'
                THEN settings -> ${TEAM_SMART_STARTERS_LAST_REFRESH} END AS last
      FROM teams WHERE id = ${teamId}`);
  const parsed = lastRefreshSchema.safeParse(res.rows[0]?.last);
  return parsed.success ? parsed.data : null;
}

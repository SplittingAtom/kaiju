import { eq, siteSettings, type KaijuDb } from "@kaiju/db";
import { z } from "zod";

/**
 * The last team namespace reconcile (KOBE-115) as the Site console sees it (KOBE-850): counts and
 * times only, kept in one `site_settings` row so any replica can answer (the reconcile runs on
 * one replica at a time under a lock). Namespace names stay in the server log.
 */
export const TEAM_RECONCILE_KEY = "sandbox.team_reconcile.last";

/** A record older than this many reconcile intervals is stale (reconciles stopped): ignored. */
export const STALE_INTERVALS = 3;

const stateSchema = z.object({
  at: z.iso.datetime(),
  namespaces: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  /** When the current run of failing reconciles began; null while none fail. */
  firstFailedAt: z.iso.datetime().nullable(),
  intervalSeconds: z.number().int().nonnegative(),
});

export type TeamReconcileState = z.infer<typeof stateSchema>;

/** Parses the stored row; anything unreadable counts as no record. */
export function parseTeamReconcileState(value: string | undefined): TeamReconcileState | null {
  if (value === undefined) return null;
  try {
    const parsed = stateSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The next record: `firstFailedAt` carries over while failures continue, so the Site card says
 * how long they have lasted, not when the last check ran (review L2).
 */
export function nextTeamReconcileState(
  previous: TeamReconcileState | null,
  summary: { readonly namespaces: number; readonly failed: number },
  intervalSeconds: number,
  now: Date,
): TeamReconcileState {
  const at = now.toISOString();
  const firstFailedAt =
    summary.failed === 0 ? null : ((previous?.failed ? previous.firstFailedAt : null) ?? at);
  return {
    at,
    namespaces: summary.namespaces,
    failed: summary.failed,
    firstFailedAt,
    intervalSeconds,
  };
}

/** Whether the record still describes the install (a recent reconcile wrote it). */
export function isCurrent(state: TeamReconcileState, now: Date): boolean {
  // An interval of 0 means "only at start": the record is current until the next start.
  if (state.intervalSeconds === 0) return true;
  const age = now.getTime() - Date.parse(state.at);
  return age <= STALE_INTERVALS * state.intervalSeconds * 1000;
}

/**
 * Records a reconcile that failed somewhere, or clears the record once none fail. A healthy
 * install never writes the row, so a fresh install's `site_settings` stays empty for
 * `kaiju restore` (KOBE-850 CI: the restore refuses a target with settings rows). The key is also
 * listed as background-job bookkeeping (`JOB_SETTING_KEYS`) for an install restored while failing.
 */
export async function recordTeamReconcile(
  db: KaijuDb,
  summary: { readonly namespaces: number; readonly failed: number },
  intervalSeconds: number,
  now: Date = new Date(),
): Promise<void> {
  if (summary.failed === 0) {
    await db.delete(siteSettings).where(eq(siteSettings.key, TEAM_RECONCILE_KEY));
    return;
  }
  const next = nextTeamReconcileState(await readTeamReconcile(db), summary, intervalSeconds, now);
  const value = JSON.stringify(next);
  await db
    .insert(siteSettings)
    .values({ key: TEAM_RECONCILE_KEY, value })
    .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: now } });
}

export async function readTeamReconcile(db: KaijuDb): Promise<TeamReconcileState | null> {
  const [row] = await db
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, TEAM_RECONCILE_KEY));
  return parseTeamReconcileState(row?.value);
}

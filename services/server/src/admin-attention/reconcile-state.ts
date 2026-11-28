import { eq, siteSettings, type KaijuDb } from "@kaiju/db";
import { z } from "zod";

/**
 * The last team namespace reconcile (KOBE-115) as the Site console sees it (KOBE-850): counts and
 * a time only, kept in one `site_settings` row so any replica can answer (the reconcile runs on
 * one replica at a time under a lock). Namespace names stay in the server log.
 */
export const TEAM_RECONCILE_KEY = "sandbox.team_reconcile.last";

const stateSchema = z.object({
  at: z.iso.datetime(),
  namespaces: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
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

export async function recordTeamReconcile(
  db: KaijuDb,
  summary: { readonly namespaces: number; readonly failed: number },
  now: Date = new Date(),
): Promise<void> {
  const value = JSON.stringify({
    at: now.toISOString(),
    namespaces: summary.namespaces,
    failed: summary.failed,
  } satisfies TeamReconcileState);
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

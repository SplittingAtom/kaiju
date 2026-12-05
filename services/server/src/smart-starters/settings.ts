import { sql, type KaijuDb, type KaijuTx, withTeam } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";

/**
 * Smart Starters settings (KOBE-893, spec docs/specs/smart-starters.md SS2): the Site setting that
 * allows the feature (default allowed, SSD7), each Workspace's own switch (default off, Workspace
 * admins) and each member's opt-out in a Workspace. The feature is active in a Workspace only when
 * both the Site allows it and the Workspace turned it on.
 */

/** `site_settings` key: `true` / `false`; missing or anything else = allowed (SSD7). */
export const SMART_STARTERS_ALLOWED_KEY = "smart_starters.allowed";
/** The `teams.settings` key of the Workspace switch (jsonb, no migration); missing = off. */
export const TEAM_SMART_STARTERS_SETTING = "smart_starters_enabled";

type Reader = Pick<KaijuTx, "execute">;

export interface WorkspaceSmartStarters {
  readonly enabled: boolean;
  readonly site_allowed: boolean;
  /** Both on: the job runs and chips are served. */
  readonly active: boolean;
}

/** Whether the Site allows Smart Starters (only an explicit `false` forbids them). */
export async function readSmartStartersAllowed(db: Reader): Promise<boolean> {
  const res = await db.execute<{ value: string }>(sql`
    SELECT value FROM public.site_settings WHERE key = ${SMART_STARTERS_ALLOWED_KEY}`);
  return res.rows[0]?.value !== "false";
}

/** Stores the Site setting and audits it (`site.settings.updated`) when it changed. */
export async function storeSmartStartersAllowed(tx: KaijuTx, allowed: boolean): Promise<void> {
  if ((await readSmartStartersAllowed(tx)) === allowed) return;
  await tx.execute(sql`
    INSERT INTO public.site_settings (key, value) VALUES (${SMART_STARTERS_ALLOWED_KEY}, ${String(allowed)})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
  await recordAudit(tx, {
    action: "site.settings.updated",
    target: { setting: "smart_starters_allowed", value: allowed },
  });
}

async function readEnabled(tx: Reader, teamId: string, lock: boolean): Promise<boolean> {
  const res = await tx.execute<{ on: boolean | null }>(sql`
    SELECT (settings -> ${TEAM_SMART_STARTERS_SETTING}) = 'true'::jsonb AS on
      FROM teams WHERE id = ${teamId} ${lock ? sql`FOR NO KEY UPDATE` : sql``}`);
  const row = res.rows[0];
  if (!row) throw new Error("team not found");
  return row.on === true;
}

/** The Workspace switch with the Site setting (`teams` is a site table: by id). */
export async function readWorkspaceSmartStarters(
  db: KaijuDb | KaijuTx,
  teamId: string,
): Promise<WorkspaceSmartStarters> {
  const enabled = await readEnabled(db, teamId, false);
  const siteAllowed = await readSmartStartersAllowed(db);
  return { enabled, site_allowed: siteAllowed, active: enabled && siteAllowed };
}

/** The team's settings as an object: a malformed (non-object) value counts as empty. */
const SETTINGS_OBJECT = sql`CASE WHEN jsonb_typeof(settings) = 'object' THEN settings ELSE '{}'::jsonb END`;

export type SetWorkspaceResult =
  | { readonly ok: true; readonly settings: WorkspaceSmartStarters }
  | { readonly ok: false; readonly code: "smart_starters_not_allowed" };

/**
 * Turns the Workspace's Smart Starters on or off, audited (`team.smart_starters_changed`)
 * when it changed. Turning on is refused while the Site forbids the feature. Turning off deletes
 * the generated starters and the resource counts at once (SSD8); an admin's own starters stay.
 */
export async function setWorkspaceSmartStarters(
  db: KaijuDb,
  teamId: string,
  enabled: boolean,
): Promise<SetWorkspaceResult> {
  return withTeam(db, teamId, async (tx) => {
    const current = await readEnabled(tx, teamId, true);
    const siteAllowed = await readSmartStartersAllowed(tx);
    if (enabled && !current && !siteAllowed) {
      return { ok: false, code: "smart_starters_not_allowed" } as const;
    }
    const settings = { enabled, site_allowed: siteAllowed, active: enabled && siteAllowed };
    if (current === enabled) return { ok: true, settings } as const;
    await tx.execute(sql`
      UPDATE teams
         SET settings = jsonb_set(${SETTINGS_OBJECT}, ${`{${TEAM_SMART_STARTERS_SETTING}}`}::text[],
                                  to_jsonb(${enabled}::boolean))
       WHERE id = ${teamId}`);
    if (enabled) {
      await recordAudit(tx, {
        action: "team.smart_starters_changed",
        teamId,
        target: { enabled },
      });
      return { ok: true, settings } as const;
    }
    const starters = await tx.execute(sql`
      DELETE FROM smart_starters WHERE team_id = ${teamId} AND origin = 'generated'`);
    const resources = await tx.execute(sql`
      DELETE FROM smart_starter_resources WHERE team_id = ${teamId}`);
    await recordAudit(tx, {
      action: "team.smart_starters_changed",
      teamId,
      target: {
        enabled,
        deletedStarters: starters.rowCount ?? 0,
        deletedResources: resources.rowCount ?? 0,
      },
    });
    return { ok: true, settings } as const;
  });
}

/** Whether the member keeps their conversations out of the Workspace's Smart Starters. */
export async function readOptedOut(db: KaijuDb, teamId: string, userId: string): Promise<boolean> {
  return withTeam(db, teamId, async (tx) => {
    const res = await tx.execute(sql`
      SELECT 1 FROM smart_starter_opt_outs WHERE team_id = ${teamId} AND user_id = ${userId}`);
    return res.rows.length > 0;
  });
}

/**
 * Sets the member's own opt-out in the Workspace, audited (`team.smart_starters_opt_out_changed`, the
 * member as actor) when it changed. Counted from the next refresh (SSD6).
 */
export async function setOptedOut(
  db: KaijuDb,
  teamId: string,
  userId: string,
  optedOut: boolean,
): Promise<boolean> {
  return withTeam(db, teamId, async (tx) => {
    const res = optedOut
      ? await tx.execute(sql`
          INSERT INTO smart_starter_opt_outs (team_id, user_id) VALUES (${teamId}, ${userId})
          ON CONFLICT DO NOTHING`)
      : await tx.execute(sql`
          DELETE FROM smart_starter_opt_outs WHERE team_id = ${teamId} AND user_id = ${userId}`);
    if ((res.rowCount ?? 0) > 0) {
      await recordAudit(tx, {
        action: "team.smart_starters_opt_out_changed",
        teamId,
        target: { optedOut },
      });
    }
    return optedOut;
  });
}

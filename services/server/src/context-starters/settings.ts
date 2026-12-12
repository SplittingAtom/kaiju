import { sql, type KaijuDb, type KaijuTx, withTeam } from "@kaiju/db";
import type { ContextStarterMember, ContextStartersWorkspace } from "@kaiju/protocol";
import { recordAudit } from "../audit/record.js";

/**
 * Context-aware starters settings (KOBE-1001, spec smart-starters 7.3 "Settings and the member's
 * hide", CS-4): a Site setting that allows the feature (missing = allowed), each Workspace's own
 * switch (missing = **on**, unlike the nightly Smart Starters), and each member's own hide. All
 * three are independent of the nightly Smart Starters switches and opt-out.
 */

/** `site_settings` key: `true` / `false`; missing or anything else = allowed. */
export const CONTEXT_STARTERS_ALLOWED_KEY = "context_starters.allowed";
/** The `teams.settings` key of the Workspace switch (jsonb, no migration); missing = on. */
export const TEAM_CONTEXT_STARTERS_SETTING = "context_starters_enabled";

type Reader = Pick<KaijuTx, "execute">;

/** Whether the Site allows context-aware starters (only an explicit `false` forbids them). */
export async function readContextStartersAllowed(db: Reader): Promise<boolean> {
  const res = await db.execute<{ value: string }>(sql`
    SELECT value FROM public.site_settings WHERE key = ${CONTEXT_STARTERS_ALLOWED_KEY}`);
  return res.rows[0]?.value !== "false";
}

/** Stores the Site setting and audits it (`site.settings.updated`) when it changed. */
export async function storeContextStartersAllowed(tx: KaijuTx, allowed: boolean): Promise<void> {
  if ((await readContextStartersAllowed(tx)) === allowed) return;
  await tx.execute(sql`
    INSERT INTO public.site_settings (key, value) VALUES (${CONTEXT_STARTERS_ALLOWED_KEY}, ${String(allowed)})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
  await recordAudit(tx, {
    action: "site.settings.updated",
    target: { setting: "context_starters_allowed", value: allowed },
  });
}

/** The Workspace switch: anything but an explicit `false` is on (CS-4). */
async function readEnabled(tx: Reader, teamId: string, lock: boolean): Promise<boolean> {
  const res = await tx.execute<{ off: boolean | null }>(sql`
    SELECT CASE WHEN jsonb_typeof(settings) = 'object'
                THEN (settings -> ${TEAM_CONTEXT_STARTERS_SETTING}) = 'false'::jsonb END AS off
      FROM teams WHERE id = ${teamId} ${lock ? sql`FOR NO KEY UPDATE` : sql``}`);
  const row = res.rows[0];
  if (!row) throw new Error("team not found");
  return row.off !== true;
}

/** The Workspace switch with the Site setting (`teams` is a site table: by id). */
export async function readWorkspaceContextStarters(
  db: KaijuDb | KaijuTx,
  teamId: string,
): Promise<ContextStartersWorkspace> {
  const enabled = await readEnabled(db, teamId, false);
  const siteAllowed = await readContextStartersAllowed(db);
  return { enabled, site_allowed: siteAllowed, active: enabled && siteAllowed };
}

const SETTINGS_OBJECT = sql`CASE WHEN jsonb_typeof(settings) = 'object' THEN settings ELSE '{}'::jsonb END`;

/**
 * Turns the Workspace's context-aware starters on or off, audited (`team.context_starters_changed`)
 * when it changed. Turning off deletes the Workspace's cached chips at once. Turning on while the
 * Site forbids the feature is stored (the switch is the Workspace's own) but stays inactive.
 */
export async function setWorkspaceContextStarters(
  db: KaijuDb,
  teamId: string,
  enabled: boolean,
): Promise<ContextStartersWorkspace> {
  return withTeam(db, teamId, async (tx) => {
    const current = await readEnabled(tx, teamId, true);
    const siteAllowed = await readContextStartersAllowed(tx);
    const settings = { enabled, site_allowed: siteAllowed, active: enabled && siteAllowed };
    if (current === enabled) return settings;
    await tx.execute(sql`
      UPDATE teams
         SET settings = jsonb_set(${SETTINGS_OBJECT}, ${`{${TEAM_CONTEXT_STARTERS_SETTING}}`}::text[],
                                  to_jsonb(${enabled}::boolean))
       WHERE id = ${teamId}`);
    if (enabled) {
      await recordAudit(tx, {
        action: "team.context_starters_changed",
        teamId,
        target: { enabled },
      });
      return settings;
    }
    const deleted = await tx.execute(sql`
      DELETE FROM context_starter_cache WHERE team_id = ${teamId}`);
    await recordAudit(tx, {
      action: "team.context_starters_changed",
      teamId,
      target: { enabled, deletedCached: deleted.rowCount ?? 0 },
    });
    return settings;
  });
}

async function readHidden(tx: Reader, teamId: string, userId: string): Promise<boolean> {
  const res = await tx.execute<{ hidden: boolean }>(sql`
    SELECT hidden FROM context_starter_member_prefs
     WHERE team_id = ${teamId} AND user_id = ${userId}`);
  return res.rows[0]?.hidden === true;
}

/** The member's own hide and whether the feature is on for the Workspace (inside `withTeam`). */
export async function readMemberInTx(
  tx: KaijuTx,
  teamId: string,
  userId: string,
): Promise<ContextStarterMember> {
  const workspace = await readWorkspaceContextStarters(tx, teamId);
  return { hidden: await readHidden(tx, teamId, userId), active: workspace.active };
}

export async function readMember(
  db: KaijuDb,
  teamId: string,
  userId: string,
): Promise<ContextStarterMember> {
  return withTeam(db, teamId, (tx) => readMemberInTx(tx, teamId, userId));
}

/**
 * Sets the member's own hide in the Workspace, audited (`team.context_starters_hide_changed`,
 * the member as actor) when it changed.
 */
export async function setHidden(
  db: KaijuDb,
  teamId: string,
  userId: string,
  hidden: boolean,
): Promise<ContextStarterMember> {
  return withTeam(db, teamId, async (tx) => {
    const before = await readHidden(tx, teamId, userId);
    if (before !== hidden) {
      await tx.execute(sql`
        INSERT INTO context_starter_member_prefs (team_id, user_id, hidden)
        VALUES (${teamId}, ${userId}, ${hidden})
        ON CONFLICT (team_id, user_id) DO UPDATE SET hidden = EXCLUDED.hidden, updated_at = now()`);
      await recordAudit(tx, {
        action: "team.context_starters_hide_changed",
        teamId,
        target: { hidden },
      });
    }
    return readMemberInTx(tx, teamId, userId);
  });
}

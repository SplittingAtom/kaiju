import { and, asc, eq, sql } from "drizzle-orm";
import type { KaijuDb, KaijuTx } from "./client.js";
import { teams } from "./schema/index.js";
import { TEAM_ID_SETTING, USER_ID_SETTING } from "./settings.js";
import { teamStateIn, WORKING_TEAM_STATES } from "./team-states.js";

/**
 * Skills QuickSetup (KOBE-993; CLAUDE.md non-negotiables, user-approved 2026-12-12). While the Site
 * setting Setup mode is on (it turns itself off after 7 days), a Site admin may read and change
 * skill placement in any Workspace without being a member: only skill metadata and installs. This
 * module is the only way in: `withQuickSetupTeam()` visits one Workspace in its own transaction
 * under scanTeams()'s rules, and refuses while Setup mode is off. Its callers are pinned by
 * `quick-setup-callers.test.ts`, and the tables they may name by the same test.
 */

/** `site_settings` key: the ISO time Setup mode ends; missing or past = off. */
export const SKILLS_SETUP_MODE_KEY = "skills.setup_mode_until";
/** How long Setup mode stays on after it is turned on (QS-7). */
export const SKILLS_SETUP_MODE_DAYS = 7;

type Reader = Pick<KaijuTx, "execute">;

export interface SkillsSetupMode {
  readonly on: boolean;
  /** When it ends (on), or when it ended (off after running out); null when never on or off. */
  readonly until: Date | null;
}

/** Setup mode as stored: on while its end lies ahead. A malformed value counts as off. */
export async function readSkillsSetupMode(db: Reader): Promise<SkillsSetupMode> {
  const res = await db.execute<{ until: string | Date | null; on: boolean | null }>(sql`
    SELECT CASE WHEN value ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN value::timestamptz END AS until,
           CASE WHEN value ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN value::timestamptz > now() END AS on
      FROM public.site_settings WHERE key = ${SKILLS_SETUP_MODE_KEY}`);
  const row = res.rows[0];
  if (!row?.until) return { on: false, until: null };
  return { on: row.on === true, until: new Date(row.until) };
}

/**
 * Refuses unless Setup mode is on, holding its `site_settings` row (FOR SHARE) until the caller's
 * transaction ends: a turn-off (which deletes or rewrites the row) waits for every QuickSetup act
 * already running, and no act starts after it (review M2). Every QuickSetup write calls it first.
 */
export async function requireSkillsSetupMode(tx: KaijuTx): Promise<void> {
  const res = await tx.execute<{ on: boolean | null }>(sql`
    SELECT CASE WHEN value ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN value::timestamptz > now() END AS on
      FROM public.site_settings WHERE key = ${SKILLS_SETUP_MODE_KEY} FOR SHARE`);
  if (res.rows[0]?.on !== true) throw new SetupModeOffError();
}

/** Thrown when Setup mode is off (or ran out) as a QuickSetup act starts. */
export class SetupModeOffError extends Error {
  readonly code = "setup_mode_off";
  constructor() {
    super("Setup mode is off: turn it on in Site console → Settings.");
  }
}

/** Thrown when the Workspace is not one QuickSetup may visit (unknown, the Registry, not active). */
export class QuickSetupTeamError extends Error {
  readonly code = "team_not_found";
  constructor() {
    super("No such Workspace.");
  }
}

export interface QuickSetupTeam {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

/** Working Workspaces QuickSetup may place skills in (not the Registry team), by name (QS-1). */
export async function quickSetupTeams(db: KaijuDb | KaijuTx): Promise<QuickSetupTeam[]> {
  return db
    .select({ id: teams.id, slug: teams.slug, name: teams.name })
    .from(teams)
    .where(and(eq(teams.registry, false), teamStateIn(WORKING_TEAM_STATES)))
    .orderBy(asc(teams.name), asc(teams.slug));
}

/**
 * Runs `visit` in one Workspace for QuickSetup, in its own transaction (scanTeams()'s rules,
 * KOBE-697): refused when a team or a user scope is already set, refused while Setup mode is off
 * (checked inside the transaction), the team id taken only from `teams` (a bound parameter: an
 * active, non-Registry Workspace), set transaction-locally and cleared before it returns. The
 * caller records its `quick_setup.*` audit in `visit`, so every change is audited per Workspace.
 * `caller` names the act in errors. Only the files in `quick-setup-callers.test.ts` may call it.
 */
export async function withQuickSetupTeam<T>(
  db: KaijuDb,
  teamId: string,
  caller: string,
  visit: (tx: KaijuTx, team: QuickSetupTeam) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const current = await tx.execute<{ team: string | null; member: string | null }>(
      sql`SELECT NULLIF(current_setting(${TEAM_ID_SETTING}, true), '') AS team,
                 NULLIF(current_setting(${USER_ID_SETTING}, true), '') AS member`,
    );
    if (current.rows[0]?.team || current.rows[0]?.member) {
      throw new Error(`${caller}: cannot run inside a team or user transaction`);
    }
    await requireSkillsSetupMode(tx);
    // `teamId` is only compared, never set: the id set below comes from the row.
    const [team] = await tx
      .select({ id: teams.id, slug: teams.slug, name: teams.name })
      .from(teams)
      .where(
        and(
          sql`${teams.id}::text = ${teamId}`,
          eq(teams.registry, false),
          teamStateIn(WORKING_TEAM_STATES),
        ),
      );
    if (!team) throw new QuickSetupTeamError();
    await tx.execute(sql`SELECT set_config(${TEAM_ID_SETTING}, ${team.id}, true)`);
    const result = await visit(tx, team);
    // Savepoints keep transaction-local settings; clear it so nothing downstream inherits a team.
    await tx.execute(sql`SELECT set_config(${TEAM_ID_SETTING}, '', true)`);
    return result;
  });
}

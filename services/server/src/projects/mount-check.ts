import {
  and,
  asc,
  eq,
  siteSettings,
  sql,
  teams,
  teamStateIn,
  withTeam,
  WORKING_TEAM_STATES,
  type KaijuDb,
} from "@kaiju/db";
import { timeJob } from "@kaiju/telemetry";
import type { Logger } from "pino";
import { startPassInterval, type StopLoop } from "../loops.js";
import type { ReconcileLock } from "../sandbox/reconcile-lock.js";
import type { ProjectMounts } from "./mounts.js";

/**
 * The periodic check of project and shared folder files in members' workspaces (KOBE-1208, AT8).
 *
 * After a change, members are updated from a queue in memory (`ProjectMounts.projectChanged`): a
 * server that stops loses it, and an update can fail. Run start corrects its own member, but
 * someone who only uses the Files panel has no run. So every {@link MOUNT_CHECK_MS} each replica
 * tries again what failed there, and one of them goes on with the next {@link MOUNT_CHECK_MEMBERS}
 * members, Workspace by Workspace, from where the last check stopped. A member who has what they
 * should costs a few reads and no write.
 */
export const MOUNT_CHECK_MS = 60_000;
export const MOUNT_CHECK_MEMBERS = 100;
export const MOUNT_CHECK_LOCK = "kaiju.project-mounts-check";
export const MOUNT_CHECK_LEASE_KEY = "projects.mounts_check.last_pass_at";
/** `<team id>/<user id>` checked last, `""` to start from the first. */
export const MOUNT_CHECK_CURSOR_KEY = "projects.mounts_check.cursor";

export interface MountCheckOptions {
  readonly db: KaijuDb;
  readonly mounts: ProjectMounts;
  readonly members?: number;
  readonly log: Pick<Logger, "warn">;
}

const NOBODY = "00000000-0000-0000-0000-000000000000";
const CURSOR = /^([0-9a-f-]{36})\/([0-9a-f-]{36})?$/;

async function readCursor(db: KaijuDb): Promise<readonly [teamId: string, userId: string]> {
  const [row] = await db
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, MOUNT_CHECK_CURSOR_KEY));
  const at = CURSOR.exec(row?.value ?? "");
  return [at?.[1] ?? NOBODY, at?.[2] ?? NOBODY];
}

async function writeCursor(db: KaijuDb, value: string): Promise<void> {
  await db
    .insert(siteSettings)
    .values({ key: MOUNT_CHECK_CURSOR_KEY, value })
    .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: new Date() } });
}

/**
 * Checks the next members and returns how many. Whoever has a workspace counts, so someone who
 * left and whose files were not taken away is found too. A Workspace that fails is logged and left
 * for the next round, so it can't keep the check from the ones after it.
 */
export async function checkMounts(o: MountCheckOptions): Promise<number> {
  const { db, mounts, log, members = MOUNT_CHECK_MEMBERS } = o;
  if (!mounts.enabled) return 0;
  const [fromTeam, fromUser] = await readCursor(db);
  const next = await db
    .select({ id: teams.id })
    .from(teams)
    .where(and(teamStateIn(WORKING_TEAM_STATES), sql`${teams.id} >= ${fromTeam}`))
    .orderBy(asc(teams.id))
    .limit(members);
  let checked = 0;
  for (const { id: teamId } of next) {
    const after = teamId === fromTeam ? fromUser : NOBODY;
    const room = members - checked;
    let users: string[];
    try {
      users = await withTeam(db, teamId, async (tx) => {
        const res = await tx.execute<{ user_id: string }>(sql`
          SELECT user_id FROM team_members WHERE team_id = ${teamId} AND user_id > ${after}
          UNION
          SELECT user_id FROM workspace_sync WHERE team_id = ${teamId} AND user_id > ${after}
          ORDER BY user_id LIMIT ${room}`);
        return res.rows.map((r) => r.user_id);
      });
      await mounts.checkUsers(teamId, users);
    } catch (err) {
      log.warn({ err, teamId }, "project files check: could not check a workspace");
      continue;
    }
    checked += users.length;
    const last = users.at(-1);
    if (last !== undefined && checked >= members) {
      await writeCursor(db, `${teamId}/${last}`);
      return checked;
    }
  }
  const lastTeam = next.at(-1)?.id;
  const more = next.length === members && lastTeam !== undefined;
  // A full list of Workspaces with hardly any members: go on after the last of them.
  await writeCursor(db, more ? `${lastTeam}/ffffffff-ffff-ffff-ffff-ffffffffffff` : "");
  return checked;
}

export function startMountCheck(o: MountCheckOptions & { readonly lock: ReconcileLock }): StopLoop {
  return startPassInterval(MOUNT_CHECK_MS, async () => {
    o.mounts.retryFailed();
    try {
      await timeJob("project-mounts-check", () => o.lock.runExclusive(() => checkMounts(o)));
    } catch (err) {
      o.log.warn({ err }, "project files check failed");
    }
  });
}

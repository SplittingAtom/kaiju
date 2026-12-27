import {
  listTeamChoices,
  readLastTeam,
  sql,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { NotificationKind } from "@kaiju/protocol";
import { activeSiteAdmins } from "../break-glass/store.js";
import { logger } from "../logger.js";
import type { RosterTarget } from "./access.js";

/**
 * Agents roster notices (KOBE-1146, KOBE-1148; spec agents-roster §6.4, §7.9). A proposal tells
 * the roster's admins; a decision tells the proposer; an admin's assign, pin behind, suspend or
 * remove tells the agent's owner. Never whoever acted. Proposals and decisions are emailed too
 * (§6.4), through the notification email outbox (`notifications/email.ts`); the owner's notices
 * are in-app only (the spec names no email for them).
 *
 * Where a notice lives: notifications are a team table (the member's bell in a Workspace). A team
 * roster's notices are written in that Workspace, in the roster write's own transaction
 * (`withTeam()`), to its active members only: an owner who is not a member there hears nothing,
 * so no notice crosses into another Workspace. A site roster's notices go to each recipient's
 * home Workspace (the one they last made active if they still belong to it, else their first
 * active one by id: the memory Site relay's rule, KOBE-653), each in its own `withTeam()`
 * transaction once the write committed; a recipient in no Workspace has no bell. Ids only: the
 * agent's and actor's names are read when listed or mailed.
 *
 * Best effort: a notice that cannot be written is logged and never fails the roster write (team:
 * a savepoint; site: after the commit).
 */

export type RosterNoticeKind = Extract<NotificationKind, `agent.roster.${string}`>;

/** Kinds that are emailed as well (§6.4: proposals and their decisions). */
export const EMAILED_ROSTER_KINDS: readonly RosterNoticeKind[] = [
  "agent.roster.proposal_received",
  "agent.roster.proposal_approved",
  "agent.roster.proposal_declined",
];

export interface RosterNotice {
  readonly kind: RosterNoticeKind;
  /** Who is told; the actor is always left out. */
  readonly to: readonly string[];
  readonly agentId: string;
  readonly roster: RosterTarget;
  readonly actorUserId: string;
  /** `pinned_behind`: the version the entry is pinned to. */
  readonly version?: number | undefined;
}

/** Notices a roster write collects, written once it succeeded (`writeTeamNotices` / `sendSiteNotices`). */
export type RosterNotices = RosterNotice[];

const recipientsOf = (n: RosterNotice) => [...new Set(n.to)].filter((u) => u !== n.actorUserId);

const uuids = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** Writes `notice` for those of `to` who are active members of `teamId`, in `tx` (RLS). */
async function writeIn(
  tx: KaijuTx,
  teamId: string,
  notice: RosterNotice,
  to: readonly string[],
): Promise<number> {
  if (to.length === 0) return 0;
  const version = notice.kind === "agent.roster.pinned_behind" ? (notice.version ?? null) : null;
  const res = await tx.execute<{ id: string }>(sql`
    INSERT INTO notifications
           (team_id, user_id, kind, actor_user_id, agent_id, agent_roster, agent_version)
    SELECT ${teamId}::uuid, m.user_id, ${notice.kind}::text, ${notice.actorUserId}::uuid,
           ${notice.agentId}::uuid, ${notice.roster}::text, ${version}::int
      FROM team_members m
      JOIN users u ON u.id = m.user_id AND u.deactivated_at IS NULL
     WHERE m.team_id = ${teamId} AND m.user_id IN (${uuids(to)})
    RETURNING id`);
  if (res.rows.length > 0 && EMAILED_ROSTER_KINDS.includes(notice.kind)) {
    await tx.execute(sql`
      INSERT INTO notification_emails (team_id, notification_id)
      SELECT ${teamId}::uuid, n.id FROM notifications n
       WHERE n.team_id = ${teamId} AND n.id IN (${uuids(res.rows.map((r) => r.id))})
      ON CONFLICT DO NOTHING`);
  }
  return res.rows.length;
}

function logFailure(err: unknown, notice: RosterNotice, teamId: string | null) {
  const code = (err as { code?: unknown; cause?: { code?: unknown } }).code;
  const cause = (err as { cause?: { code?: unknown } }).cause?.code;
  logger.error(
    { team: teamId, kind: notice.kind, agent_id: notice.agentId, code: code ?? cause ?? null },
    "agent roster notice not recorded",
  );
}

/** A team roster's notices, in its write's transaction (`withTeam(teamId)`), each in a savepoint. */
export async function writeTeamNotices(
  tx: KaijuTx,
  teamId: string,
  notices: readonly RosterNotice[],
): Promise<void> {
  for (const notice of notices) {
    try {
      await tx.transaction((sp) => writeIn(sp, teamId, notice, recipientsOf(notice)));
    } catch (err) {
      logFailure(err, notice, teamId);
    }
  }
}

/** The team's admins (who decide its roster's proposals, `team.agents.manage`). */
export async function teamAdminsOf(tx: KaijuTx, teamId: string): Promise<string[]> {
  const { rows } = await tx.execute<{ user_id: string }>(sql`
    SELECT user_id FROM team_members WHERE team_id = ${teamId} AND role = 'team_admin'
     ORDER BY user_id`);
  return rows.map((r) => r.user_id);
}

/** Active Site admins (who decide the site roster's proposals). */
export async function siteAdminsOf(db: KaijuDb | KaijuTx): Promise<string[]> {
  return (await activeSiteAdmins(db)).map((a) => a.id);
}

/**
 * The Workspace whose bell a site-level notice goes to: the one the user last made active while
 * they still belong to it, else their first active Workspace by id; null when they have none.
 */
export async function homeWorkspaceOf(db: KaijuDb, userId: string): Promise<string | null> {
  const [last, choices] = await Promise.all([
    readLastTeam(db, userId),
    listTeamChoices(db, userId),
  ]);
  // Working Workspaces only: not one pending deletion (read-only), not the Registry team.
  const ids = choices
    .filter((c) => c.state === "active" && !c.registry)
    .map((c) => c.teamId)
    .sort();
  return last !== null && ids.includes(last) ? last : (ids[0] ?? null);
}

/** A site roster's notices, after its write committed: each recipient in their home Workspace. */
export async function sendSiteNotices(
  db: KaijuDb,
  notices: readonly RosterNotice[],
): Promise<void> {
  for (const notice of notices) {
    for (const userId of recipientsOf(notice)) {
      let home: string | null = null;
      try {
        home = await homeWorkspaceOf(db, userId);
        if (home === null) continue;
        const team = home;
        await withTeam(db, team, (tx) => writeIn(tx, team, notice, [userId]));
      } catch (err) {
        logFailure(err, notice, home);
      }
    }
  }
}

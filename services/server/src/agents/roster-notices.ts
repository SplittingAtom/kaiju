import {
  inArray,
  scanTeams,
  sql,
  userLastTeams,
  withTeam,
  WORKING_TEAM_STATES,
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
 *
 * Against floods (KOBE-1146 review): an admin gets no second `proposal_received` for the same
 * agent and roster while an earlier one is unread or less than an hour old, and a proposal that is
 * withdrawn or decided drops the admins' unsent proposal emails (`proposal_closed`). A member's
 * "Email me about agent roster proposals and decisions" (`roster_emails` in their preferences) is
 * checked when the email is sent; the in-app notice always stays.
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

/**
 * A proposal was withdrawn or decided: its admins' unsent proposal emails are dropped. `to`: the
 * admins whose home Workspaces hold them (site roster); a team roster's are all in its Workspace.
 */
export interface ProposalClosed {
  readonly kind: "proposal_closed";
  readonly to: readonly string[];
  readonly agentId: string;
  readonly roster: RosterTarget;
  readonly actorUserId: string;
}

export type RosterEvent = RosterNotice | ProposalClosed;

/** Notices a roster write collects, written once it succeeded (`writeTeamNotices` / `sendSiteNotices`). */
export type RosterNotices = RosterEvent[];

// A closing drops the actor's own queued email too; a notice never tells the actor.
const recipientsOf = (n: RosterEvent) =>
  [...new Set(n.to)].filter((u) => n.kind === "proposal_closed" || u !== n.actorUserId);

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
       ${
         notice.kind === "agent.roster.proposal_received"
           ? sql`AND NOT EXISTS (
         SELECT 1 FROM notifications p
          WHERE p.team_id = ${teamId} AND p.user_id = m.user_id
            AND p.kind = 'agent.roster.proposal_received'
            AND p.agent_id = ${notice.agentId} AND p.agent_roster = ${notice.roster}
            AND (p.read_at IS NULL OR p.created_at > now() - interval '1 hour'))`
           : sql``
       }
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

/** Drops the unsent proposal emails of `agentId` on `roster` in `teamId` (RLS). */
async function closeIn(tx: KaijuTx, teamId: string, closed: ProposalClosed): Promise<number> {
  const res = await tx.execute(sql`
    UPDATE notification_emails SET status = 'skipped', last_error = 'proposal_closed',
           lease_until = NULL
     WHERE team_id = ${teamId} AND status = 'pending'
       AND notification_id IN (
         SELECT id FROM notifications
          WHERE team_id = ${teamId} AND kind = 'agent.roster.proposal_received'
            AND agent_id = ${closed.agentId} AND agent_roster = ${closed.roster})`);
  return res.rowCount ?? 0;
}

const apply = (tx: KaijuTx, teamId: string, event: RosterEvent, to: readonly string[]) =>
  event.kind === "proposal_closed" ? closeIn(tx, teamId, event) : writeIn(tx, teamId, event, to);

function logFailure(err: unknown, notice: RosterEvent, teamId: string | null) {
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
  notices: readonly RosterEvent[],
): Promise<void> {
  for (const notice of notices) {
    try {
      await tx.transaction((sp) => apply(sp, teamId, notice, recipientsOf(notice)));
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
 * The Workspace whose bell a site-level notice goes to, per user: the one they last made active
 * while they still belong to it and it is active (not the Registry team), else their first such
 * Workspace by id; users in none are left out. One scan of the Workspaces for all of them.
 */
export async function homeWorkspacesOf(
  db: KaijuDb,
  userIds: readonly string[],
): Promise<Map<string, string>> {
  const users = [...new Set(userIds)];
  if (users.length === 0) return new Map();
  const visits = await scanTeams(db, "homeWorkspacesOf", WORKING_TEAM_STATES, async (tx, team) => {
    if (team.registry) return undefined;
    const { rows } = await tx.execute<{ user_id: string }>(sql`
      SELECT user_id FROM team_members
       WHERE team_id = ${team.id} AND user_id IN (${uuids(users)})`);
    return rows.length === 0 ? undefined : { teamId: team.id, members: rows.map((r) => r.user_id) };
  });
  const last = new Map(
    (
      await db
        .select({ userId: userLastTeams.userId, teamId: userLastTeams.teamId })
        .from(userLastTeams)
        .where(inArray(userLastTeams.userId, users))
    ).map((r) => [r.userId, r.teamId]),
  );
  const homes = new Map<string, string>();
  for (const user of users) {
    const mine = visits
      .filter((v) => v.members.includes(user))
      .map((v) => v.teamId)
      .sort();
    const lastTeam = last.get(user);
    const home = lastTeam !== undefined && mine.includes(lastTeam) ? lastTeam : mine[0];
    if (home !== undefined) homes.set(user, home);
  }
  return homes;
}

/** A site roster's notices, after its write committed: each recipient in their home Workspace. */
export async function sendSiteNotices(db: KaijuDb, notices: readonly RosterEvent[]): Promise<void> {
  if (notices.length === 0) return;
  let homes: Map<string, string>;
  try {
    homes = await homeWorkspacesOf(db, notices.flatMap(recipientsOf));
  } catch (err) {
    for (const notice of notices) logFailure(err, notice, null);
    return;
  }
  for (const notice of notices) {
    for (const userId of recipientsOf(notice)) {
      const home = homes.get(userId);
      if (home === undefined) continue;
      try {
        await withTeam(db, home, (tx) => apply(tx, home, notice, [userId]));
      } catch (err) {
        logFailure(err, notice, home);
      }
    }
  }
}

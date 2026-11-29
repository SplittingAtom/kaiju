import {
  and,
  asc,
  eq,
  gt,
  isNull,
  LIVE_TEAM_STATES,
  scanTeams,
  sql,
  teamInvitations,
  teamMembers,
  users,
  teamStateOf,
  withTeam,
  type KaijuDb,
  type KaijuTx,
  type TeamRole,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { normalizeEmail } from "./site-invites.js";
import { reopenRetentionInTx } from "../offboarding/reopen.js";

/** Team invitations stay open for 14 days (no secret involved: acceptance needs a signed-in user). */
export const TEAM_INVITE_TTL_DAYS = 14;

// Database clock for expiry, as for site invitations.
const teamInviteExpiry = sql`now() + make_interval(days => ${TEAM_INVITE_TTL_DAYS})`;

export interface TeamInvite {
  readonly id: string;
  readonly email: string;
  readonly role: TeamRole;
  readonly expiresAt: string;
}

export interface TeamInviteSummary extends TeamInvite {
  readonly invitedBy: { readonly id: string; readonly name: string };
  readonly createdAt: string;
  readonly status: "pending" | "expired";
}

/**
 * Invites an address into the team (or renews the invitation with the new role). The answer is
 * the same whether or not the address belongs to a Kaiju user; only current members (visible on the
 * roster anyway) are reported.
 */
export async function inviteToTeam(
  db: KaijuDb,
  teamId: string,
  input: {
    readonly email: string;
    readonly role: TeamRole;
    readonly invitedBy: string;
    /**
     * KOBE-621: the address's invitation as the person saw it: its role, or null for none. Another
     * state (checked under the row's lock) is `changed_since_approval` and nothing changes.
     */
    readonly expectedRole?: TeamRole | null | undefined;
  },
): Promise<TeamInvite | "already_member" | "changed_since_approval"> {
  const email = normalizeEmail(input.email);
  return withTeam(db, teamId, async (tx) => {
    const [member] = await tx
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(and(eq(teamMembers.teamId, teamId), eq(users.email, email)));
    if (member) return "already_member";
    const values = {
      role: input.role,
      invitedBy: input.invitedBy,
      createdAt: sql`now()`,
      expiresAt: teamInviteExpiry,
    };
    const key = and(eq(teamInvitations.teamId, teamId), eq(teamInvitations.email, email));
    if (input.expectedRole !== undefined && input.expectedRole !== null) {
      const [open] = await tx
        .select({ role: teamInvitations.role })
        .from(teamInvitations)
        .where(key)
        .for("update");
      if (open?.role !== input.expectedRole) return "changed_since_approval";
    }
    const returning = { id: teamInvitations.id, expiresAt: teamInvitations.expiresAt };
    const [row] =
      input.expectedRole === null
        ? // None expected: a concurrent invitation of the address wins and this one changes nothing.
          await tx
            .insert(teamInvitations)
            .values({ teamId, email, ...values })
            .onConflictDoNothing()
            .returning(returning)
        : await tx
            .insert(teamInvitations)
            .values({ teamId, email, ...values })
            .onConflictDoUpdate({
              target: [teamInvitations.teamId, teamInvitations.email],
              set: values,
            })
            .returning(returning);
    if (!row && input.expectedRole === null) return "changed_since_approval";
    if (!row) throw new Error("team invitation upsert returned no row");
    await recordAudit(tx, {
      action: "identity.team_invitation.created",
      teamId,
      target: { invitationId: row.id, role: input.role },
    });
    return { id: row.id, email, role: input.role, expiresAt: row.expiresAt.toISOString() };
  });
}

export async function listTeamInvites(db: KaijuDb, teamId: string): Promise<TeamInviteSummary[]> {
  const rows = await withTeam(db, teamId, (tx) =>
    tx
      .select({
        id: teamInvitations.id,
        email: teamInvitations.email,
        role: teamInvitations.role,
        invitedById: users.id,
        invitedByName: users.name,
        createdAt: teamInvitations.createdAt,
        expiresAt: teamInvitations.expiresAt,
        live: sql<boolean>`${teamInvitations.expiresAt} > now()`,
      })
      .from(teamInvitations)
      .innerJoin(users, eq(users.id, teamInvitations.invitedBy))
      .where(eq(teamInvitations.teamId, teamId))
      .orderBy(asc(teamInvitations.createdAt)),
  );
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    role: r.role,
    invitedBy: { id: r.invitedById, name: r.invitedByName },
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    status: r.live ? "pending" : "expired",
  }));
}

export async function revokeTeamInvite(
  db: KaijuDb,
  teamId: string,
  id: string,
  /** KOBE-621: revoke only while the invitation still offers this role (the approved before-state). */
  expectedRole?: TeamRole,
): Promise<boolean | "changed_since_approval"> {
  return withTeam(db, teamId, async (tx) => {
    const key = and(eq(teamInvitations.teamId, teamId), eq(teamInvitations.id, id));
    if (expectedRole !== undefined) {
      const [open] = await tx
        .select({ role: teamInvitations.role })
        .from(teamInvitations)
        .where(key)
        .for("update");
      if (open === undefined) return false;
      if (open.role !== expectedRole) return "changed_since_approval";
    }
    const rows = await tx.delete(teamInvitations).where(key).returning({ id: teamInvitations.id });
    if (rows.length === 0) return false;
    await recordAudit(tx, {
      action: "identity.team_invitation.revoked",
      teamId,
      target: { invitationId: id },
    });
    return true;
  });
}

/**
 * The user's address when it is verified, else null (review finding 1): a team invitation is
 * matched on the address, so an address an identity provider did not vouch for (an Entra `email`
 * without `xms_edov`, a generic `email` without `email_verified`) must never list, accept or
 * decline someone else's invitation. Local and invited users are always verified.
 */
export async function verifiedEmailOf(
  db: KaijuDb | KaijuTx,
  userId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ email: users.email, verified: users.emailVerified })
    .from(users)
    .where(eq(users.id, userId));
  return row?.verified ? normalizeEmail(row.email) : null;
}

/**
 * The invited user joins: consumes their open invitation to the team and adds the membership, in
 * one team transaction. `email` must be the signed-in user's own address, and verified (re-read). The invitation
 * counts only while its inviter is still an active team admin of this team (the authority to grant
 * any team role): the inviter's membership and user rows are share-locked, so a concurrent demotion,
 * removal or deactivation either waits for this to finish (and then revokes nothing left) or wins
 * and the invitation is refused. Null when no valid invitation exists (unknown team, expired,
 * revoked, inviter without authority: one answer); an invalid one is deleted.
 */
export async function acceptTeamInvite(
  db: KaijuDb,
  teamId: string,
  user: { readonly id: string; readonly email: string },
): Promise<TeamRole | null> {
  const email = normalizeEmail(user.email);
  return withTeam(db, teamId, async (tx) => {
    // Nobody joins a Workspace in deletion (KOBE-789, §5.4); same answer as no invitation.
    // Share-locked, so an approval waits for a join already past this check.
    if ((await teamStateOf(tx, teamId, { lock: true })) !== "active") return null;
    // Only the user's own verified address counts (review finding 1), re-read here.
    if ((await verifiedEmailOf(tx, user.id)) !== email) return null;
    const [invite] = await tx
      .delete(teamInvitations)
      .where(
        and(
          eq(teamInvitations.teamId, teamId),
          eq(teamInvitations.email, email),
          gt(teamInvitations.expiresAt, sql`now()`),
        ),
      )
      .returning({ role: teamInvitations.role, invitedBy: teamInvitations.invitedBy });
    if (!invite) return null;
    const [inviter] = await tx
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(
        and(
          eq(teamMembers.teamId, teamId),
          eq(teamMembers.userId, invite.invitedBy),
          eq(teamMembers.role, "team_admin"),
          isNull(users.deactivatedAt),
        ),
      )
      .for("share");
    if (!inviter) return null;
    const joined = await tx
      .insert(teamMembers)
      .values({ teamId, userId: user.id, role: invite.role })
      .onConflictDoNothing()
      .returning({ role: teamMembers.role });
    // A returning member's old 30-day record is reopened (KOBE-386 review H1).
    if (joined.length > 0) await reopenRetentionInTx(tx, teamId, [user.id]);
    // Already a member that Kaiju added for the Skill reviewer grant: accepting an invitation
    // makes them the team's own member, so taking the grant later keeps them (KOBE-331 review).
    // A row an identity provider manages stays managed: only an audited Take over makes it the
    // team's own (KOBE-627, SSO10).
    if (joined.length === 0)
      await tx
        .update(teamMembers)
        .set({ addedVia: null })
        .where(
          and(
            eq(teamMembers.teamId, teamId),
            eq(teamMembers.userId, user.id),
            eq(teamMembers.addedVia, "skill_reviewer_grant"),
          ),
        );
    const [membership] = await tx
      .select({ role: teamMembers.role })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, user.id)));
    // Recorded only when the invitation actually made them a member.
    if (joined.length > 0) {
      await recordAudit(tx, {
        action: "identity.team_invitation.accepted",
        teamId,
        target: { userId: user.id, role: invite.role, invitedBy: invite.invitedBy },
      });
    }
    return membership?.role ?? null;
  });
}

/**
 * Deletes the pending invitations a user sent in a team, inside the caller's team transaction:
 * used when they lose the authority to invite (demoted below team admin or removed).
 */
export async function revokeInvitesSentBy(tx: KaijuTx, teamId: string, userId: string) {
  await tx
    .delete(teamInvitations)
    .where(and(eq(teamInvitations.teamId, teamId), eq(teamInvitations.invitedBy, userId)));
}

/** Deletes a user's pending invitations in every team (deactivation), team by team under RLS. */
export async function revokeAllInvitesSentBy(db: KaijuDb, userId: string): Promise<void> {
  await scanTeams(db, "revokeAllInvitesSentBy", LIVE_TEAM_STATES, async (tx, team) => {
    await revokeInvitesSentBy(tx, team.id, userId);
    return undefined;
  });
}

/** The invited user says no; the invitation is deleted. */
export async function declineTeamInvite(
  db: KaijuDb,
  teamId: string,
  email: string,
): Promise<boolean> {
  return withTeam(db, teamId, async (tx) => {
    const rows = await tx
      .delete(teamInvitations)
      .where(
        and(eq(teamInvitations.teamId, teamId), eq(teamInvitations.email, normalizeEmail(email))),
      )
      .returning({ id: teamInvitations.id });
    if (rows.length === 0) return false;
    await recordAudit(tx, { action: "identity.team_invitation.declined", teamId, target: {} });
    return true;
  });
}

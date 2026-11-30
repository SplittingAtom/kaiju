import { sql, teams, users, eq, withTeam, type KaijuDb } from "@kaiju/db";
import type { Logger } from "pino";
import { activeSiteAdmins } from "../break-glass/store.js";
import type { ServerDeps } from "../deps.js";
import { readMailAppName } from "../mail/app-name.js";
import { CONSOLE_PATHS } from "../mail/console-paths.js";
import type { MailMessage, Mailer } from "../mail/mailer.js";
import {
  deletionApprovedMessage,
  deletionCancelledMessage,
  deletionCancelledNoticeMessage,
  deletionHaltedMessage,
  deletionNoticeMessage,
  deletionRequestedMessage,
  namespaceStuckMessage,
  type MemberNotice,
} from "./messages.js";

/**
 * Who hears about a Workspace deletion (KOBE-790, spec delete-workspace §5.3, §5.4):
 * - the request, the approval and a cancel: every active Site admin and the Workspace's active
 *   Workspace admins, by email (one per address);
 * - every member (admins included): a bell notice and an email at the approval, 7 days and 1 day
 *   before `delete_after`, and at a cancel of an approved deletion (KOBE-862, written by the
 *   cancel's clean-up, `applyCancelEffects`). A notice row is the claim (`notifications_deletion_uniq`): only the
 *   members a pass actually wrote a row for are emailed, so a repeated pass sends nothing twice.
 * Best effort after the change committed: a failure is logged, never thrown (the audit log is the
 * record). A process without a mail relay (the scheduler) writes no member notice, so the claim
 * and its email stay together, as for git expiry notices.
 */

type Deps = Pick<ServerDeps, "database" | "mailer" | "background" | "publicUrl">;

export interface NoticeLog {
  readonly log: Pick<Logger, "warn" | "error">;
}

async function nameOf(db: KaijuDb, userId: string): Promise<string> {
  const [row] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  return row?.name ?? "A site admin";
}

/** Active Site admins (the owner included) and the Workspace's active admins, one per address. */
export async function deletionAdminAddresses(db: KaijuDb, teamId: string): Promise<string[]> {
  const site = await activeSiteAdmins(db);
  const team = await withTeam(db, teamId, async (tx) => {
    const res = await tx.execute<{ email: string }>(sql`
      SELECT u.email FROM team_members tm
        JOIN users u ON u.id = tm.user_id AND u.deactivated_at IS NULL
       WHERE tm.team_id = ${teamId} AND tm.role = 'team_admin'`);
    return res.rows.map((r) => r.email);
  });
  return [...new Set([...site.map((a) => a.email), ...team])].sort();
}

function sendAll(
  mailer: Mailer,
  messages: readonly MailMessage[],
  log: NoticeLog["log"],
  teamId: string,
) {
  return (async () => {
    // One send per address: a refused address doesn't stop the others.
    for (const m of messages) {
      try {
        await mailer.send(m);
      } catch (err) {
        log.warn({ err, team_id: teamId }, "workspace deletion email not sent");
      }
    }
  })();
}

interface Team {
  readonly id: string;
  readonly name: string;
}

type AdminMail =
  | {
      readonly kind: "requested";
      readonly by: string;
      readonly reason: string;
      readonly ownerOnly: boolean;
    }
  | { readonly kind: "approved"; readonly by: string; readonly deleteAfter: Date }
  | { readonly kind: "cancelled"; readonly by: string; readonly reason: string }
  | JobAdminMail;

/** The deletion job's own news: no person did it. */
export type JobAdminMail =
  /** The deletion job stopped (KOBE-793). */
  | { readonly kind: "halted"; readonly reason: "legal_hold" | "failed"; readonly step: string }
  /** The namespace stayed Terminating for more than 30 minutes (KOBE-795); the job goes on. */
  | {
      readonly kind: "namespace_stuck";
      readonly namespace: string;
      readonly remaining: readonly string[];
    };

/** Emails the Site admins and the Workspace's admins, in the background. */
export function mailDeletionAdmins(deps: Deps, team: Team, mail: AdminMail, n: NoticeLog): void {
  if (deps.mailer.disabled) return;
  deps.background.run(
    "workspace deletion admin email failed",
    async () => {
      const db = deps.database.db;
      const [to, appName, actor] = await Promise.all([
        deletionAdminAddresses(db, team.id),
        readMailAppName(db),
        mail.kind === "halted" || mail.kind === "namespace_stuck"
          ? Promise.resolve("")
          : nameOf(db, mail.by),
      ]);
      const consoleUrl = `${deps.publicUrl}${CONSOLE_PATHS.siteTeams}`;
      const common = (addr: string) => ({ to: addr, appName, teamName: team.name, consoleUrl });
      const messages = to.map((addr) => {
        switch (mail.kind) {
          case "requested":
            return deletionRequestedMessage({
              ...common(addr),
              requesterName: actor,
              reason: mail.reason,
              ownerOnly: mail.ownerOnly,
            });
          case "approved":
            return deletionApprovedMessage({
              ...common(addr),
              approverName: actor,
              deleteAfter: mail.deleteAfter,
            });
          case "cancelled":
            return deletionCancelledMessage({
              ...common(addr),
              cancellerName: actor,
              reason: mail.reason,
            });
          case "halted":
            return deletionHaltedMessage({ ...common(addr), reason: mail.reason, step: mail.step });
          case "namespace_stuck":
            return namespaceStuckMessage({
              ...common(addr),
              namespace: mail.namespace,
              remaining: mail.remaining,
            });
        }
      });
      await sendAll(deps.mailer, messages, n.log, team.id);
    },
    { team_id: team.id },
  );
}

const KIND: Readonly<Record<MemberNotice, string>> = {
  scheduled: "team.deletion.scheduled",
  reminder_week: "team.deletion.reminder_week",
  reminder_day: "team.deletion.reminder_day",
};

export interface MemberNoticeInput {
  readonly team: Team;
  readonly notice: MemberNotice;
  /** The approver: the notice names them (`actor_user_id`). */
  readonly approverId: string;
  readonly deleteAfter: Date;
}

/**
 * Writes the notice for every member who has not had it yet (only while the Workspace is still
 * pending deletion), then emails those members. Returns how many were noticed.
 */
export async function noticeMembers(
  d: { readonly db: KaijuDb; readonly mailer: Mailer; readonly publicUrl: string } & NoticeLog,
  input: MemberNoticeInput,
): Promise<number> {
  if (d.mailer.disabled) return 0;
  const teamId = input.team.id;
  const noticed = await withTeam(d.db, teamId, async (tx) => {
    // Notices belong to one approval (review M1): any left from an earlier, cancelled one (a
    // cancel whose clean-up never ran) are removed first, so they cannot hold the unique index.
    await tx.execute(sql`
      DELETE FROM notifications
       WHERE team_id = ${teamId} AND kind LIKE 'team.deletion.%'
         -- team-walker-ok: this one Workspace's approval time.
         AND created_at < (SELECT deletion_approved_at FROM teams WHERE id = ${teamId})`);
    const res = await tx.execute<{ email: string }>(sql`
      WITH pending AS (
        -- team-walker-ok: this one Workspace, share-locked so a cancel waits for the notices.
        SELECT id FROM teams WHERE id = ${teamId} AND state = 'pending_deletion' FOR SHARE),
      written AS (
        INSERT INTO notifications (team_id, user_id, kind, actor_user_id)
        SELECT tm.team_id, tm.user_id, ${KIND[input.notice]}, ${input.approverId}::uuid
          FROM team_members tm JOIN pending p ON p.id = tm.team_id
          JOIN users u ON u.id = tm.user_id AND u.deactivated_at IS NULL
         WHERE tm.team_id = ${teamId}
        ON CONFLICT DO NOTHING
        RETURNING user_id)
      SELECT u.email FROM written w JOIN users u ON u.id = w.user_id ORDER BY u.email`);
    return res.rows.map((r) => r.email);
  });
  // At the approval the admins get the admins' email instead (review L5), whoever writes it.
  const skip =
    input.notice === "scheduled" && noticed.length > 0
      ? new Set(await deletionAdminAddresses(d.db, teamId))
      : new Set<string>();
  const toMail = noticed.filter((e) => !skip.has(e));
  if (toMail.length > 0) {
    const appName = await readMailAppName(d.db);
    const signInUrl = `${d.publicUrl}${CONSOLE_PATHS.chat}`;
    await sendAll(
      d.mailer,
      toMail.map((to) =>
        deletionNoticeMessage({
          to,
          appName,
          teamName: input.team.name,
          notice: input.notice,
          deleteAfter: input.deleteAfter,
          signInUrl,
        }),
      ),
      d.log,
      teamId,
    );
  }
  return noticed.length;
}

/**
 * Emails the members a cancel's clean-up just noticed (KOBE-862). `skipAdmins`: the route mails
 * the admins the cancel with its reason, so they get that instead (as at the approval); the pass
 * finishing a cancel whose route stopped sends nobody that, so it mails every noticed member.
 */
export async function mailCancelNotices(
  d: { readonly db: KaijuDb; readonly mailer: Mailer; readonly publicUrl: string } & NoticeLog,
  teamId: string,
  noticed: readonly string[],
  opts: { readonly skipAdmins: boolean },
): Promise<void> {
  if (d.mailer.disabled || noticed.length === 0) return;
  const skip = opts.skipAdmins
    ? new Set(await deletionAdminAddresses(d.db, teamId))
    : new Set<string>();
  const toMail = noticed.filter((e) => !skip.has(e));
  if (toMail.length === 0) return;
  const [[team], appName] = await Promise.all([
    d.db.select({ name: teams.name }).from(teams).where(eq(teams.id, teamId)),
    readMailAppName(d.db),
  ]);
  const signInUrl = `${d.publicUrl}${CONSOLE_PATHS.chat}`;
  await sendAll(
    d.mailer,
    toMail.map((to) =>
      deletionCancelledNoticeMessage({ to, appName, teamName: team?.name ?? "", signInUrl }),
    ),
    d.log,
    teamId,
  );
}

/**
 * Which reminder is due for a deletion approved at `approvedAt` and due at `deleteAfter`, at
 * `now`: the 1-day one from a day before, the 7-day one from a week before. A reminder whose
 * moment came before the approval (a grace period shorter than it, on a test site) is skipped:
 * the approval's own notice said it.
 */
export function reminderDue(approvedAt: Date, deleteAfter: Date, now: number): MemberNotice | null {
  const DAY = 86_400_000;
  const at = (days: number) => deleteAfter.getTime() - days * DAY;
  if (now >= at(1)) return approvedAt.getTime() < at(1) ? "reminder_day" : null;
  if (now >= at(7)) return approvedAt.getTime() < at(7) ? "reminder_week" : null;
  return null;
}

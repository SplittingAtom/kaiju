import { countBackgroundFailure } from "@kaiju/telemetry";
import {
  and,
  eq,
  notificationEmails,
  sql,
  teams,
  teamStateIn,
  VISIBLE_TEAM_STATES,
  withTeam,
  type KaijuDb,
} from "@kaiju/db";
import {
  scheduleRecurrenceSchema,
  type NotificationKind,
  type ScheduleRecurrence,
} from "@kaiju/protocol";
import type { ServerDeps } from "../deps.js";
import { logger } from "../logger.js";
import { readAppName } from "../branding/settings.js";
import { scheduledRunMessage, type ScheduledRunOutcome } from "../mail/messages.js";
import { rosterProposalMessage, type RosterEmailKind } from "../mail/agent-roster-messages.js";
import type { MailMessage } from "../mail/mailer.js";

/**
 * Scheduled-run notification emails (spec D32, KOBE-179). Rows are queued by `record.ts` in the
 * transaction that ends the run; this delivers them **at least once**, per team under its RLS:
 * claimed with a lease (`lease_until`, SKIP LOCKED) so replicas do not double-send, marked sent
 * once the SMTP server accepted the message, retried with backoff, given up (`failed`) after
 * {@link NOTIFICATION_EMAIL_MAX_ATTEMPTS}. The claim's `attempts` is the fencing token: the lease
 * is renewed before each send and every settle names it, so a replica whose lease ran out can
 * neither send again nor overwrite the row (KOBE-179 review). A recipient who is deactivated or no longer a member of
 * the team is skipped. Delivery runs right after a scheduled run ends (startup/process-jobs.ts) and from every
 * server replica's sweep. The message carries metadata only (see `scheduledRunMessage`). Agents
 * roster proposals and their decisions (KOBE-1146) use the same outbox (`rosterProposalMessage`).
 */
export const NOTIFICATION_EMAIL_MAX_ATTEMPTS = 8;
export const NOTIFICATION_EMAIL_SWEEP_MS = 60_000;
const LEASE = "5 minutes";
/** Small enough that a batch of slow sends (≤ 40 s each, mailer timeouts) ends well inside a lease. */
const BATCH = 5;
const backoffMinutes = (attempts: number) => Math.min(2 ** attempts, 60);

type Claimed = {
  id: string;
  attempts: number;
  user_id: string;
  kind: NotificationKind;
  thread_id: string | null;
  skipped_count: number | null;
  recurrence: unknown;
  tz: string | null;
  /** False once the owner turned email off for the schedule (null: schedule deleted). */
  notify_email: boolean | null;
  /** `agent.roster.*` (KOBE-1146): the roster, the agent's name and who acted. */
  agent_roster: "team" | "site" | null;
  agent_name: string | null;
  actor_name: string | null;
  /** The recipient's `roster_emails` preference as text ("false": turned off; null: default on). */
  roster_emails: string | null;
};

const ROSTER_EMAIL_KINDS: readonly string[] = [
  "agent.roster.proposal_received",
  "agent.roster.proposal_approved",
  "agent.roster.proposal_declined",
] satisfies readonly RosterEmailKind[];

const OUTCOME: Partial<Record<NotificationKind, ScheduledRunOutcome>> = {
  "schedule.run.succeeded": "succeeded",
  "schedule.run.failed": "failed",
  "schedule.run.interrupted": "interrupted",
  "schedule.run.skipped_actions": "skipped_actions",
};

/** When a schedule runs, in words: "daily at 09:00 (Europe/Berlin)". No prompt text. */
export function scheduleWhen(recurrence: ScheduleRecurrence, tz: string): string {
  switch (recurrence.kind) {
    case "cron":
      return `cron ${recurrence.expr} (${tz})`;
    case "daily":
      return `daily at ${recurrence.at} (${tz})`;
    case "weekdays":
      return `weekdays at ${recurrence.at} (${tz})`;
    case "weekly":
      return `weekly on ${recurrence.days.join(", ")} at ${recurrence.at} (${tz})`;
  }
}

function whenOf(row: Claimed): string | null {
  const parsed = scheduleRecurrenceSchema.safeParse(row.recurrence);
  return parsed.success && row.tz ? scheduleWhen(parsed.data, row.tz) : null;
}

async function claim(db: KaijuDb, teamId: string): Promise<Claimed[]> {
  return withTeam(db, teamId, async (tx) => {
    // A row whose last attempt never settled (crash, DB error) is given up once its lease ends.
    await tx.execute(sql`
      UPDATE notification_emails SET status = 'failed', last_error = 'max_attempts', lease_until = NULL
       WHERE team_id = ${teamId} AND status = 'pending'
         AND attempts >= ${NOTIFICATION_EMAIL_MAX_ATTEMPTS}
         AND (lease_until IS NULL OR lease_until <= now())`);
    const result = await tx.execute<Claimed>(sql`
      WITH claimed AS (
        UPDATE notification_emails SET attempts = attempts + 1,
               lease_until = now() + ${LEASE}::interval
         WHERE team_id = ${teamId} AND id IN (
               SELECT id FROM notification_emails
                WHERE team_id = ${teamId} AND status = 'pending' AND next_attempt_at <= now()
                  AND (lease_until IS NULL OR lease_until <= now())
                  AND attempts < ${NOTIFICATION_EMAIL_MAX_ATTEMPTS}
                ORDER BY created_at LIMIT ${BATCH}
                FOR UPDATE SKIP LOCKED)
        RETURNING id, attempts, notification_id)
      SELECT c.id, c.attempts, n.user_id, n.kind, n.thread_id, n.skipped_count,
             s.recurrence, s.tz, s.notify_email, n.agent_roster,
             (SELECT COALESCE(a.frontmatter->>'name', a.slug) FROM site_agents a
               WHERE a.id = n.agent_id) AS agent_name,
             (SELECT u.name FROM users u WHERE u.id = n.actor_user_id) AS actor_name,
             (SELECT u.ui_preferences->>'roster_emails' FROM users u WHERE u.id = n.user_id)
               AS roster_emails
        FROM claimed c
        JOIN notifications n ON n.team_id = ${teamId} AND n.id = c.notification_id
        LEFT JOIN schedules s ON s.team_id = ${teamId} AND s.id = n.schedule_id`);
    return result.rows;
  });
}

async function settle(
  db: KaijuDb,
  teamId: string,
  row: Claimed,
  outcome: "sent" | "skipped" | "retry",
  error?: string,
): Promise<void> {
  const where = fenced(teamId, row);
  const values =
    outcome === "sent"
      ? { status: "sent" as const, sentAt: sql`now()`, lastError: null }
      : outcome === "skipped"
        ? { status: "skipped" as const, lastError: error ?? null }
        : row.attempts < NOTIFICATION_EMAIL_MAX_ATTEMPTS
          ? {
              lastError: error ?? null,
              nextAttemptAt: sql`now() + make_interval(mins => ${backoffMinutes(row.attempts)})`,
            }
          : { status: "failed" as const, lastError: error ?? null };
  if (outcome === "retry" && "status" in values) {
    logger.error(
      { team: teamId, emailId: row.id, attempts: row.attempts },
      "notification email gave up",
    );
  }
  await withTeam(db, teamId, (tx) =>
    tx
      .update(notificationEmails)
      .set({ ...values, leaseUntil: null })
      .where(where),
  );
}

/** Our claim on the row: still pending and not re-claimed since (attempts is the token). */
const fenced = (teamId: string, row: Claimed) =>
  and(
    eq(notificationEmails.teamId, teamId),
    eq(notificationEmails.id, row.id),
    eq(notificationEmails.status, "pending"),
    eq(notificationEmails.attempts, row.attempts),
  );

/** Extends our lease right before a send; false when another replica owns the row now. */
async function renew(db: KaijuDb, teamId: string, row: Claimed): Promise<boolean> {
  const renewed = await withTeam(db, teamId, (tx) =>
    tx
      .update(notificationEmails)
      .set({ leaseUntil: sql`now() + ${LEASE}::interval` })
      .where(fenced(teamId, row))
      .returning({ id: notificationEmails.id }),
  );
  return renewed.length > 0;
}

/** Mail errors can quote the recipient's address: log the codes only. */
function mailError(err: unknown): { code?: unknown; responseCode?: unknown; name?: unknown } {
  if (typeof err !== "object" || err === null) return {};
  const e = err as { code?: unknown; responseCode?: unknown; name?: unknown };
  return { code: e.code, responseCode: e.responseCode, name: e.name };
}

/** The recipient's address while they are active and still in the team; null otherwise. */
async function recipient(db: KaijuDb, teamId: string, userId: string): Promise<string | null> {
  const res = await withTeam(db, teamId, (tx) =>
    tx.execute<{ email: string }>(sql`
      SELECT u.email FROM users u
        JOIN team_members m ON m.team_id = ${teamId} AND m.user_id = u.id
       WHERE u.id = ${userId} AND u.deactivated_at IS NULL`),
  );
  return res.rows[0]?.email ?? null;
}

export type DeliverDeps = Pick<ServerDeps, "database" | "mailer" | "publicUrl">;

interface Context {
  readonly appName: string;
  readonly teamName: string;
  readonly publicUrl: string;
}

/** The row's message, or why it is not sent (a settled `skipped` code). */
function messageOf(row: Claimed, to: string, ctx: Context): MailMessage | string {
  if (ROSTER_EMAIL_KINDS.includes(row.kind)) {
    // The member turned roster emails off (KOBE-1146, Chris 2026-12-27): the notice stays.
    if (row.roster_emails === "false") return "notify_off";
    if (row.agent_roster === null || row.agent_name === null) return "agent_gone";
    return rosterProposalMessage({
      appName: ctx.appName,
      to,
      kind: row.kind as RosterEmailKind,
      roster: row.agent_roster,
      agentName: row.agent_name,
      actorName: row.actor_name ?? "Someone",
      teamName: ctx.teamName,
      publicUrl: ctx.publicUrl,
    });
  }
  const outcome = OUTCOME[row.kind];
  if (!outcome || row.thread_id === null) return "no_run";
  if (row.notify_email === false) return "notify_off";
  return scheduledRunMessage({
    appName: ctx.appName,
    to,
    outcome,
    teamName: ctx.teamName,
    when: whenOf(row),
    skippedCount: row.skipped_count,
    threadLink: `${ctx.publicUrl}/?thread=${row.thread_id}`,
    schedulesLink: `${ctx.publicUrl}/me/schedules`,
  });
}

/** Sends the team's due notification emails. Never throws; returns how many were sent. */
export async function deliverNotificationEmails(
  deps: DeliverDeps,
  teamId: string,
): Promise<number> {
  // No relay here (the scheduler): claiming would fail the attempt and back the email off for
  // minutes (KOBE-181); a server replica's kick or sweep sends it.
  if (deps.mailer.disabled) return 0;
  const db = deps.database.db;
  let sent = 0;
  try {
    const rows = await claim(db, teamId);
    if (rows.length === 0) return 0;
    const [team] = await db.select({ name: teams.name }).from(teams).where(eq(teams.id, teamId));
    const appName = await readAppName(db);
    for (const row of rows) {
      const to = await recipient(db, teamId, row.user_id);
      if (to === null || !team) {
        await settle(db, teamId, row, "skipped", to === null ? "recipient_inactive" : "no_run");
        continue;
      }
      const message = messageOf(row, to, {
        appName,
        teamName: team.name,
        publicUrl: deps.publicUrl,
      });
      if (typeof message === "string") {
        await settle(db, teamId, row, "skipped", message);
        continue;
      }
      if (!(await renew(db, teamId, row))) continue;
      try {
        await deps.mailer.send(message);
        await settle(db, teamId, row, "sent");
        sent++;
      } catch (err) {
        logger.warn(
          { error: mailError(err), team: teamId, emailId: row.id },
          "notification email failed; will retry",
        );
        await settle(db, teamId, row, "retry", "smtp_error");
      }
    }
  } catch (err) {
    logger.error({ err, team: teamId }, "notification email delivery failed");
  }
  return sent;
}

/** Every team's due notification emails (the sweep). Never throws. */
export async function sweepNotificationEmails(deps: DeliverDeps): Promise<number> {
  if (deps.mailer.disabled) return 0;
  let sent = 0;
  try {
    // Pending deletion too: the deletion notices are mailed during the grace period (§5.4).
    const all = await deps.database.db
      .select({ id: teams.id })
      .from(teams)
      .where(teamStateIn(VISIBLE_TEAM_STATES));
    for (const { id } of all) sent += await deliverNotificationEmails(deps, id);
  } catch (err) {
    countBackgroundFailure("notification-emails");
    logger.error({ err }, "notification email sweep failed");
  }
  return sent;
}

/** Retries and anything a crashed replica left queued, on every server replica. */
export class NotificationEmailSweeper {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  /** The pass in flight (never rejects): `stop()` waits for it (KOBE-709). */
  private current: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: DeliverDeps) {}

  start(intervalMs = NOTIFICATION_EMAIL_SWEEP_MS): void {
    const run = () => {
      if (this.running) return;
      this.running = true;
      this.current = sweepNotificationEmails(this.deps).finally(() => {
        this.running = false;
      });
    };
    this.timer ??= setInterval(run, intervalMs);
    this.timer.unref();
  }

  stop(): Promise<unknown> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    return this.current;
  }
}

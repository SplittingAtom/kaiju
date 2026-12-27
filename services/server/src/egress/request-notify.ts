import { countBackgroundFailure } from "@kaiju/telemetry";
import {
  and,
  egressRequestNotifications,
  egressRequests,
  eq,
  inArray,
  siteRoles,
  sql,
  teamMembers,
  teams,
  teamStateIn,
  users,
  withTeam,
  WORKING_TEAM_STATES,
  type EgressRequestEvent,
  type EgressRequestScope,
  type KaijuDb,
} from "@kaiju/db";
import type { ServerDeps } from "../deps.js";
import { logger } from "../logger.js";
import type { MailMessage } from "../mail/mailer.js";
import { mailAppName, readMailAppName } from "../mail/app-name.js";
import { oneLine } from "../mail/messages.js";
import { CONSOLE_PATHS } from "../mail/console-paths.js";

/**
 * Request-access emails (spec D28: "notifies the team admin"; KOBE-39). Rows are queued by
 * request-store.ts in the request's own transaction; this delivers them **at least once**: claimed
 * with a lease (SKIP LOCKED, per team under its RLS), marked sent once the SMTP server accepted the
 * message, retried with backoff, given up after {@link MAX_ATTEMPTS} (logged). Delivery runs right
 * after the committing request (background) and from every replica's sweep.
 *
 * Content is metadata only: the requester's name, the host and the pattern, and the thread id —
 * never a URL path, prompt or message text.
 */
export const MAX_ATTEMPTS = 8;
const LEASE = "5 minutes";
const BATCH = 50;
export const EGRESS_REQUEST_SWEEP_MS = 60_000;

const backoffMinutes = (attempts: number) => Math.min(2 ** attempts, 60);

type Claimed = {
  id: string;
  request_id: string;
  event: EgressRequestEvent;
  recipient_id: string;
  attempts: number;
};

interface Detail {
  readonly team: string;
  readonly domain: string;
  readonly pattern: string;
  readonly threadId: string | null;
  readonly requester: string;
  /** `site`: outside the ceiling or an internal address, the site admins decide (KOBE-602). */
  readonly scope: EgressRequestScope;
}

export function requestMessage(
  publicUrl: string,
  event: EgressRequestEvent,
  detail: Detail,
  to: string,
  /** The Site's app name, ready for mail (`readMailAppName`, KOBE-834). */
  appName: string,
): MailMessage {
  const app = mailAppName(appName);
  const team = oneLine(detail.team);
  const requester = oneLine(detail.requester);
  if (event === "requested" && detail.scope === "site") {
    return {
      to,
      subject: `Access request: ${detail.pattern} for the ${team} team (site ceiling)`,
      text: [
        `${requester} asked to allow ${detail.pattern} for the ${team} team's sandboxes on ${app}.`,
        `A request to ${detail.domain} was blocked: it is outside the site's egress ceiling or resolved to an internal address, so a site admin decides.`,
        ...(detail.threadId ? [`Thread: ${detail.threadId}`] : []),
        "",
        `Approve or deny it in the site console: ${publicUrl}${CONSOLE_PATHS.siteEgress}`,
      ].join("\n"),
    };
  }
  if (event === "requested") {
    return {
      to,
      subject: `Access request: ${detail.pattern} for the ${team} team`,
      text: [
        `${requester} asked to enable ${detail.pattern} for the ${team} team's sandboxes on ${app}.`,
        `A request to ${detail.domain} was blocked by the team's egress policy.`,
        ...(detail.threadId ? [`Thread: ${detail.threadId}`] : []),
        "",
        `Approve or deny it in your team console: ${publicUrl}${CONSOLE_PATHS.teamEgress}`,
      ].join("\n"),
    };
  }
  const approved = event === "approved";
  return {
    to,
    subject: approved
      ? `${detail.pattern} is now enabled for the ${team} team`
      : `Your request for ${detail.pattern} was denied`,
    text: [
      approved
        ? `An admin enabled ${detail.pattern} for the ${team} team's sandboxes. Retry what was blocked.`
        : `An admin denied your request to enable ${detail.pattern} for the ${team} team.`,
      ...(detail.threadId ? [`Thread: ${detail.threadId}`] : []),
    ].join("\n"),
  };
}

async function claim(db: KaijuDb, teamId: string): Promise<Claimed[]> {
  return withTeam(db, teamId, async (tx) => {
    const result = await tx.execute<Claimed>(sql`
      UPDATE ${egressRequestNotifications} SET attempts = attempts + 1,
        next_attempt_at = now() + ${LEASE}::interval
      WHERE team_id = ${teamId} AND id IN (
        SELECT id FROM ${egressRequestNotifications}
        WHERE team_id = ${teamId} AND status = 'pending' AND next_attempt_at <= now()
        ORDER BY created_at LIMIT ${BATCH}
        FOR UPDATE SKIP LOCKED)
      RETURNING id, request_id, event, recipient_id, attempts`);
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
  const where = and(
    eq(egressRequestNotifications.teamId, teamId),
    eq(egressRequestNotifications.id, row.id),
  );
  await withTeam(db, teamId, async (tx) => {
    if (outcome === "sent") {
      await tx
        .update(egressRequestNotifications)
        .set({ status: "sent", sentAt: sql`now()`, lastError: null })
        .where(where);
    } else if (outcome === "skipped") {
      await tx
        .update(egressRequestNotifications)
        .set({ status: "skipped", lastError: error ?? null })
        .where(where);
    } else if (row.attempts < MAX_ATTEMPTS) {
      await tx
        .update(egressRequestNotifications)
        .set({
          lastError: error ?? null,
          nextAttemptAt: sql`now() + make_interval(mins => ${backoffMinutes(row.attempts)})`,
        })
        .where(where);
    } else {
      logger.error(
        { team: teamId, notificationId: row.id, attempts: row.attempts },
        "egress request notification gave up",
      );
      await tx
        .update(egressRequestNotifications)
        .set({ status: "failed", lastError: error ?? null })
        .where(where);
    }
  });
}

async function detailOf(
  db: KaijuDb,
  teamId: string,
  requestId: string,
): Promise<Detail | undefined> {
  return withTeam(db, teamId, async (tx) => {
    const [row] = await tx
      .select({
        domain: egressRequests.domain,
        pattern: egressRequests.pattern,
        threadId: egressRequests.threadId,
        scope: egressRequests.scope,
        requester: users.name,
        team: teams.name,
      })
      .from(egressRequests)
      .innerJoin(users, eq(users.id, egressRequests.requestedBy))
      .innerJoin(teams, eq(teams.id, egressRequests.teamId))
      .where(and(eq(egressRequests.teamId, teamId), eq(egressRequests.id, requestId)));
    return row;
  });
}

async function stillEntitled(
  db: KaijuDb,
  teamId: string,
  row: Claimed,
  scope: EgressRequestScope,
): Promise<boolean> {
  if (row.event === "requested" && scope === "site") {
    // Site-scope requests go to the site admins, members of the team or not (KOBE-602, EA1).
    const [admin] = await db
      .select({ role: siteRoles.role })
      .from(siteRoles)
      .where(
        and(eq(siteRoles.userId, row.recipient_id), inArray(siteRoles.role, ["owner", "admin"])),
      );
    return admin !== undefined;
  }
  return withTeam(db, teamId, async (tx) => {
    const [member] = await tx
      .select({ role: teamMembers.role })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, row.recipient_id)));
    if (!member) return false;
    return row.event !== "requested" || member.role === "team_admin";
  });
}

/** Sends the team's due notifications. Never throws; returns how many were sent. */
export async function deliverEgressRequestNotifications(
  deps: Pick<ServerDeps, "database" | "mailer" | "publicUrl">,
  teamId: string,
): Promise<number> {
  const db = deps.database.db;
  let sent = 0;
  // Read once per batch, and only when something is due (KOBE-834).
  let appName: string | undefined;
  try {
    for (const row of await claim(db, teamId)) {
      const detail = await detailOf(db, teamId, row.request_id);
      const [to] = await db
        .select({ email: users.email, off: users.deactivatedAt })
        .from(users)
        .where(eq(users.id, row.recipient_id));
      if (!detail || !to || to.off !== null) {
        await settle(db, teamId, row, "skipped", "recipient_inactive");
        continue;
      }
      // Still entitled at delivery: deciders for a new request, members for a decision.
      if (!(await stillEntitled(db, teamId, row, detail.scope))) {
        await settle(db, teamId, row, "skipped", "recipient_not_entitled");
        continue;
      }
      try {
        appName ??= await readMailAppName(db);
        await deps.mailer.send(
          requestMessage(deps.publicUrl, row.event, detail, to.email, appName),
        );
        await settle(db, teamId, row, "sent");
        sent++;
      } catch (err) {
        logger.warn(
          { err, team: teamId, notificationId: row.id },
          "egress request email failed; will retry",
        );
        await settle(db, teamId, row, "retry", "smtp_error");
      }
    }
  } catch (err) {
    logger.error({ err, team: teamId }, "egress request notification delivery failed");
  }
  return sent;
}

/** Every team's due notifications (the sweep). */
export async function sweepEgressRequestNotifications(
  deps: Pick<ServerDeps, "database" | "mailer" | "publicUrl">,
): Promise<number> {
  let sent = 0;
  try {
    const all = await deps.database.db
      .select({ id: teams.id })
      .from(teams)
      .where(teamStateIn(WORKING_TEAM_STATES));
    for (const { id } of all) sent += await deliverEgressRequestNotifications(deps, id);
  } catch (err) {
    countBackgroundFailure("egress-requests");
    logger.error({ err }, "egress request notification sweep failed");
  }
  return sent;
}

export class EgressRequestSweeper {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  /** The pass in flight (never rejects): `stop()` waits for it (KOBE-709). */
  private current: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: Pick<ServerDeps, "database" | "mailer" | "publicUrl">) {}

  start(intervalMs = EGRESS_REQUEST_SWEEP_MS): void {
    const run = () => {
      if (this.running) return;
      this.running = true;
      this.current = sweepEgressRequestNotifications(this.deps).finally(() => {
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

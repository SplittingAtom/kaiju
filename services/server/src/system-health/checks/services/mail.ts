import { scanTeams, sql, VISIBLE_TEAM_STATES, type KaijuDb } from "@kaiju/db";
import type { SystemCheckDef } from "../../checks.js";
import { DEFAULT_THRESHOLDS, type SystemHealthThresholds } from "../../thresholds.js";
import { docsFor, notConfigured, plural, SLOW_MS, toDate, type Rated } from "../shared.js";

/**
 * Mail (KOBE-930, spec §4.4): the two email outboxes' recent results, the Site's budget alert
 * emails and each Workspace's notification emails. Both keep a failure as a fixed code and the
 * time of the last attempt in `next_attempt_at` (the lease or the backoff), so "failed in the last
 * hour" is a failure whose last attempt falls in it. No SMTP configured: not configured.
 */

export interface MailFacts {
  readonly failedLastHour: number;
  /** The most recent settled attempts, newest first (true = failed), at most `lastFailedRed`. */
  readonly recent: readonly boolean[];
}

type Q = ReturnType<typeof sql>;

const failedSince = (table: Q, where: Q, since: string): Q => sql`
  SELECT count(*)::int AS n FROM ${table}
   WHERE ${where} AND last_error IS NOT NULL AND status IN ('pending', 'failed')
     AND next_attempt_at >= ${since}::timestamptz`;

const recentAttempts = (table: Q, where: Q, limit: number): Q => sql`
  SELECT status <> 'sent' AS failed, coalesce(sent_at, next_attempt_at) AS at FROM ${table}
   WHERE ${where} AND attempts > 0
     AND (status IN ('sent', 'failed') OR (status = 'pending' AND last_error IS NOT NULL))
   ORDER BY coalesce(sent_at, next_attempt_at) DESC LIMIT ${limit}`;

type Recent = { failed: boolean; at: Date | string };

export async function readMail(db: KaijuDb, now: Date, limit: number): Promise<MailFacts> {
  const since = new Date(now.getTime() - 3_600_000).toISOString();
  const site = sql.raw("budget_alert_emails");
  const notif = sql.raw("notification_emails");
  // The Site's outbox, outside any Workspace (RLS shows its rows only there).
  const siteFailed = await db.execute<{ n: number }>(failedSince(site, sql`true`, since));
  const siteRecent = await db.execute<Recent>(recentAttempts(site, sql`true`, limit));
  const teams = await scanTeams(
    db,
    "system health: mail",
    VISIBLE_TEAM_STATES,
    async (tx, team) => {
      const where = sql`team_id = ${team.id}::uuid`;
      const failed = await tx.execute<{ n: number }>(failedSince(notif, where, since));
      const recent = await tx.execute<Recent>(recentAttempts(notif, where, limit));
      return { failed: Number(failed.rows[0]?.n ?? 0), recent: recent.rows };
    },
  );
  const all = [...siteRecent.rows, ...teams.flatMap((t) => t.recent)]
    .map((r) => ({ failed: r.failed, at: toDate(r.at)?.getTime() ?? 0 }))
    .sort((a, b) => b.at - a.at)
    .slice(0, limit);
  return {
    failedLastHour: Number(siteFailed.rows[0]?.n ?? 0) + teams.reduce((a, t) => a + t.failed, 0),
    recent: all.map((r) => r.failed),
  };
}

export function rateMail(f: MailFacts | null, t: SystemHealthThresholds): Rated {
  if (f === null) return notConfigured("No mail server configured");
  const { lastFailedRed, failuresYellow } = t.mail;
  if (f.recent.length >= lastFailedRed && f.recent.slice(0, lastFailedRed).every(Boolean)) {
    return { status: "red", label: `The last ${lastFailedRed} emails failed to send` };
  }
  if (f.failedLastHour >= failuresYellow) {
    return {
      status: "yellow",
      label: `${plural(f.failedLastHour, "email")} failed to send in the last hour`,
      value: String(f.failedLastHour),
    };
  }
  if (f.recent.length === 0) return { status: "green", label: "No emails sent recently" };
  return { status: "green", label: "Sending" };
}

export const mailCheck: SystemCheckDef = {
  id: "mail",
  title: "Mail",
  card: "services",
  intervalMs: SLOW_MS,
  href: null,
  docs: docsFor("mail"),
  threshold: ({ mail: m }) =>
    `Problem: the last ${m.lastFailedRed} sends failed; warning: ${plural(m.failuresYellow, "failure")} in the last hour`,
  async run(ctx) {
    const t = ctx.thresholds ?? DEFAULT_THRESHOLDS;
    if (ctx.mailConfigured !== true) return rateMail(null, t);
    return rateMail(await readMail(ctx.db, ctx.now, t.mail.lastFailedRed), t);
  },
};

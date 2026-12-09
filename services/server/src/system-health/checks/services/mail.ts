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

/** Which outbox: the Site's budget alert emails, or one Workspace's notification emails. */
export type Outbox = "site" | { readonly team: string };

/**
 * A settled attempt: sent, failed for good, or pending a retry after a failure. Word for word the
 * predicate of the outboxes' `*_settled_idx` partial indexes (KOBE-949, migration
 * `*_system_health_mail_indexes.sql`), so the planner proves the index holds every row read.
 */
const SETTLED = sql.raw(
  `attempts > 0 AND (status IN ('sent', 'failed') OR (status = 'pending' AND last_error IS NOT NULL))`,
);
/** When the attempt happened: the indexes' key (after `team_id` for a Workspace's outbox). */
const AT = sql.raw("coalesce(sent_at, next_attempt_at)");

const target = (o: Outbox): { table: Q; where: Q } =>
  o === "site"
    ? { table: sql.raw("budget_alert_emails"), where: sql`true` }
    : { table: sql.raw("notification_emails"), where: sql`team_id = ${o.team}::uuid` };

/**
 * Failures whose last attempt falls after `since` (a failed or retrying row was never sent, so its
 * attempt time is `next_attempt_at`).
 */
export const mailFailedQuery = (o: Outbox, since: string): Q => {
  const { table, where } = target(o);
  return sql`
  SELECT count(*)::int AS n FROM ${table}
   WHERE ${where} AND ${SETTLED} AND status <> 'sent' AND last_error IS NOT NULL
     AND ${AT} >= ${since}::timestamptz`;
};

/** The newest `limit` settled attempts (true = failed). */
export const mailRecentQuery = (o: Outbox, limit: number): Q => {
  const { table, where } = target(o);
  return sql`
  SELECT status <> 'sent' AS failed, ${AT} AS at FROM ${table}
   WHERE ${where} AND ${SETTLED}
   ORDER BY ${AT} DESC LIMIT ${limit}`;
};

type Recent = { failed: boolean; at: Date | string };

export async function readMail(db: KaijuDb, now: Date, limit: number): Promise<MailFacts> {
  const since = new Date(now.getTime() - 3_600_000).toISOString();
  // The Site's outbox, outside any Workspace (RLS shows its rows only there).
  const siteFailed = await db.execute<{ n: number }>(mailFailedQuery("site", since));
  const siteRecent = await db.execute<Recent>(mailRecentQuery("site", limit));
  const teams = await scanTeams(
    db,
    "system health: mail",
    VISIBLE_TEAM_STATES,
    async (tx, team) => {
      const failed = await tx.execute<{ n: number }>(mailFailedQuery({ team: team.id }, since));
      const recent = await tx.execute<Recent>(mailRecentQuery({ team: team.id }, limit));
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

import { sql } from "drizzle-orm";
import { bigserial, check, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// System health (KOBE-928, spec docs/specs/system-health.md §5.1, §5.4). Site tables (†): no
// team_id, no team data; only site admins read them, through the app. One server replica at a time
// runs the checks (advisory lock) and writes the latest result per check, plus a row per status
// change for the 24 h history strip (kept 30 days, D8). Background jobs record their passes in
// `system_job_runs` for the `background_jobs` check. Labels are fixed sentences from the checks,
// never raw errors; `last_error_class` is one of a fixed set of classes, never an error message.

// `not_configured` (KOBE-948): a check for a feature that is not set up; never counted.
const STATUS = sql.raw(`('green', 'yellow', 'red', 'unknown', 'not_configured')`);

/** The latest result of each check (one row per check id). */
export const systemHealthLatest = pgTable(
  "system_health_latest",
  {
    checkId: text().primaryKey(),
    status: text().notNull(),
    label: text().notNull(),
    /** The measured value, short ("82 %"); null when the check has none. */
    value: text(),
    /** Why the check could not answer (unknown) or what is not set up (not_configured). */
    reason: text(),
    checkedAt: timestamp({ withTimezone: true }).notNull(),
    /** When the status last changed (the transition's `at`). */
    changedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    check("system_health_latest_status", sql`${t.status} IN ${STATUS}`),
    check("system_health_latest_check_id", sql`${t.checkId} ~ '^[a-z][a-z0-9_]{0,63}$'`),
  ],
);

/** Status changes only (the first result of a check is one too: from null). */
export const systemHealthTransitions = pgTable(
  "system_health_transitions",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    checkId: text().notNull(),
    fromStatus: text(),
    toStatus: text().notNull(),
    at: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    index("system_health_transitions_check_at_idx").on(t.checkId, t.at),
    index("system_health_transitions_at_idx").on(t.at),
    check(
      "system_health_transitions_status",
      sql`${t.toStatus} IN ${STATUS} AND (${t.fromStatus} IS NULL OR ${t.fromStatus} IN ${STATUS})`,
    ),
  ],
);

/** One row per background job: its interval and the outcome of its recent passes (§5.4). */
export const systemJobRuns = pgTable(
  "system_job_runs",
  {
    job: text().primaryKey(),
    intervalS: integer().notNull(),
    lastStartedAt: timestamp({ withTimezone: true }),
    lastSucceededAt: timestamp({ withTimezone: true }),
    lastFailedAt: timestamp({ withTimezone: true }),
    failuresInRow: integer().notNull().default(0),
    lastErrorClass: text(),
  },
  (t) => [
    check("system_job_runs_job", sql`${t.job} ~ '^[a-z][a-z0-9-]{0,63}$'`),
    check("system_job_runs_interval", sql`${t.intervalS} > 0`),
    check("system_job_runs_failures", sql`${t.failuresInRow} >= 0`),
    check(
      "system_job_runs_error_class",
      sql`${t.lastErrorClass} IS NULL OR ${t.lastErrorClass} IN ('timeout', 'database', 'kubernetes', 'network', 'partial', 'other')`,
    ),
  ],
);

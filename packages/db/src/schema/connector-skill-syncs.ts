import { sql } from "drizzle-orm";
import {
  bigserial,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * What queued a connector sync (KOBE-1019, MS-D; spec mcp-skills §5.2): a skill's first approval,
 * a refresh that found a skill gone or back, the connector's removal or a change of its server.
 * A Workspace turning the connector on or off runs its own step inline, in that transaction.
 */
export const CONNECTOR_SYNC_REASONS = [
  "approved",
  "refreshed",
  "connector_removed",
  "connector_changed",
] as const;
export type ConnectorSyncReason = (typeof CONNECTOR_SYNC_REASONS)[number];
export const CONNECTOR_SYNC_STATUSES = ["queued", "running", "done", "failed"] as const;
export type ConnectorSyncStatus = (typeof CONNECTOR_SYNC_STATUSES)[number];
/** Attempts before a failing job is parked as `failed` (the queue moves on). */
export const CONNECTOR_SYNC_MAX_ATTEMPTS = 5;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
const ts = () => timestamp({ withTimezone: true });

/**
 * Site-wide (†): one connector sync job (KOBE-1019, MS-D), modelled on the Default sync
 * (`skill_default_syncs`, KOBE-314). It keeps every Workspace's `team_skill_installs` of the
 * connector's skills in step with the connector's state: each team step (inside that team's
 * `withTeam`) installs the approved skills where the connector is on and removes the rest, acting
 * on the state it finds, not on the event that queued it, so every step is idempotent. Teams are
 * walked in id order; `after_team_id` is the cursor (a position only: no foreign key, never
 * returned by the API), written with the counts after every team, so a crashed job resumes where
 * it stopped. `connector_id` has no foreign key either: a job outlives nothing it needs (the
 * Catalog rows keep the binding). Counts, ids and error codes only.
 */
export const connectorSkillSyncs = pgTable(
  "connector_skill_syncs",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Queue order: drawn at insert, so it follows the order the queuing transactions commit. */
    seq: bigserial({ mode: "number" }).notNull(),
    connectorId: uuid().notNull(),
    reason: text().$type<ConnectorSyncReason>().notNull(),
    status: text().$type<ConnectorSyncStatus>().notNull().default("queued"),
    createdAt: ts().notNull().defaultNow(),
    startedAt: ts(),
    finishedAt: ts(),
    teamsDone: integer().notNull().default(0),
    afterTeamId: uuid(),
    /** Installs made, installs removed, opted-out Workspaces skipped, name conflicts skipped. */
    installed: integer().notNull().default(0),
    removed: integer().notNull().default(0),
    optedOut: integer().notNull().default(0),
    nameConflicts: integer().notNull().default(0),
    attempts: integer().notNull().default(0),
    nextAttemptAt: ts(),
    lastError: text(),
  },
  (t) => [
    unique("connector_skill_syncs_seq_unique").on(t.seq),
    index("connector_skill_syncs_queue_idx").on(t.status, t.seq),
    check("connector_skill_syncs_reason", sql`${t.reason} IN (${list(CONNECTOR_SYNC_REASONS)})`),
    check("connector_skill_syncs_status", sql`${t.status} IN (${list(CONNECTOR_SYNC_STATUSES)})`),
    check(
      "connector_skill_syncs_times",
      sql`(${t.status} = 'queued') = (${t.startedAt} IS NULL)
        AND (${t.status} IN ('done', 'failed')) = (${t.finishedAt} IS NOT NULL)`,
    ),
    check(
      "connector_skill_syncs_counts",
      sql`${t.teamsDone} >= 0 AND ${t.installed} >= 0 AND ${t.removed} >= 0
        AND ${t.optedOut} >= 0 AND ${t.nameConflicts} >= 0 AND ${t.attempts} >= 0`,
    ),
    check(
      "connector_skill_syncs_last_error",
      sql`${t.lastError} IS NULL OR ${t.lastError} ~ '^[a-z0-9_]{1,64}$'`,
    ),
  ],
);

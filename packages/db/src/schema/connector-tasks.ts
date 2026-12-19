import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { connectors } from "./connectors.js";
import { teams } from "./teams.js";

/**
 * Parked connector tasks (KOBE-987, MCP-5; the MCP Tasks extension, TK-1 "park and resume"): a
 * connector answered a tool call with a long-running task. The server polls it in the background
 * (honouring the connector's poll interval and time-to-live within Kaiju's floor and caps); when
 * it completes, the result is posted into the conversation as a new run of the thread's owner.
 *
 * Team table: team_id NOT NULL, ENABLE + FORCE RLS with the canonical policy (custom migration
 * `*_connector_tasks_rls.sql`), probe fixture in `testing/probe-fixtures/connectors.ts`. No
 * break-glass read and no legal-hold guard: a row holds ids, a state and the connector's short
 * status line, never the call's input or result (the result goes straight into the conversation
 * as a message, which is under the thread's own guards).
 *
 * Replicas never double-poll or double-resume: a poll claims due rows with `FOR UPDATE SKIP
 * LOCKED` and a lease (`lease_token`, `lease_until`), and only the lease holder may write the
 * outcome; the resumed run is created with the client key `connector-task:<id>`, so a second
 * attempt returns the same run. A row whose conversation was deleted loses `thread_id` (custom FK
 * `ON DELETE SET NULL (thread_id)`): the poller then cancels the task upstream and drops the row.
 */
export const CONNECTOR_TASK_DB_STATES = [
  "working",
  "input_required",
  "completed",
  "failed",
  "cancelling",
  "cancelled",
  "expired",
] as const;
export type ConnectorTaskDbState = (typeof CONNECTOR_TASK_DB_STATES)[number];

export const CONNECTOR_TASK_CANCEL_CAUSES = ["stopped", "member", "thread_deleted"] as const;
export type ConnectorTaskCancelCause = (typeof CONNECTOR_TASK_CANCEL_CAUSES)[number];

const quoted = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", ");

export const connectorTasks = pgTable(
  "connector_tasks",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    id: uuid().notNull().defaultRandom(),
    /** Null once the conversation was deleted (the poller cancels the task, then drops the row). */
    threadId: uuid(),
    /** The run whose tool call started the task (no FK: runs are purged with their thread). */
    runId: uuid().notNull(),
    /** The run's tool call (the card); null when Kaiju could not tell which call it was. */
    toolCallId: text(),
    /** Whose credential polls it: the member whose sandbox made the call. */
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    connectorId: uuid()
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    /** The upstream tool name and Pi's name for it. */
    tool: text().notNull(),
    piName: text().notNull(),
    /** The upstream's task id. */
    taskId: text().notNull(),
    state: text().$type<ConnectorTaskDbState>().notNull(),
    statusMessage: text(),
    failure: text(),
    /** Why Kaiju cancels it (set with `cancelling`): Stop, the member, or a deleted conversation. */
    cancelCause: text().$type<ConnectorTaskCancelCause>(),
    pollIntervalMs: integer().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    nextPollAt: timestamp({ withTimezone: true }).notNull(),
    /** Consecutive failed polls (reset by a good one). */
    pollErrors: integer().notNull().default(0),
    leaseToken: uuid(),
    leaseUntil: timestamp({ withTimezone: true }),
    resumedRunId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.id] }),
    // The thread key (team_id, thread_id) → threads ON DELETE SET NULL (thread_id) is in the
    // custom RLS migration (drizzle cannot name the column list), as for thread_app_results.
    unique("connector_tasks_upstream").on(t.teamId, t.connectorId, t.taskId),
    index("connector_tasks_thread_idx").on(t.teamId, t.threadId),
    index("connector_tasks_run_idx").on(t.teamId, t.runId),
    // The poller's scan: active rows by due time.
    index("connector_tasks_due_idx")
      .on(t.teamId, t.nextPollAt)
      .where(sql`${t.state} IN ('working', 'input_required', 'cancelling')`),
    check(
      "connector_tasks_state",
      sql`${t.state} IN (${sql.raw(quoted(CONNECTOR_TASK_DB_STATES))})`,
    ),
    check("connector_tasks_task_id", sql`char_length(${t.taskId}) BETWEEN 1 AND 256`),
    check(
      "connector_tasks_message",
      sql`${t.statusMessage} IS NULL OR char_length(${t.statusMessage}) <= 500`,
    ),
    check("connector_tasks_failure", sql`${t.failure} IS NULL OR ${t.failure} ~ '^[a-z_]{1,32}$'`),
    check(
      "connector_tasks_cancel_cause",
      sql`${t.cancelCause} IS NULL OR ${t.cancelCause} IN (${sql.raw(quoted(CONNECTOR_TASK_CANCEL_CAUSES))})`,
    ),
    check("connector_tasks_interval", sql`${t.pollIntervalMs} > 0`),
    check("connector_tasks_errors", sql`${t.pollErrors} >= 0`),
  ],
);

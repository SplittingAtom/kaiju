import { sql } from "drizzle-orm";
import { check, foreignKey, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { runs } from "./runs.js";
import { teams } from "./teams.js";

/**
 * Single-use tool calls the policy check allowed (KOBE-1094, review CR-4). A team table: one row
 * per (run, tool_call_id) the server answered for a tool whose wire frame takes its allowance once
 * (`consume`). The connection's in-memory allowances are bounded and per connection, so this row
 * is what keeps an answered call used after eviction or a reconnect: a later `policy.check` of the
 * same id in the run records its allowance as already used, and the frame is refused as replayed.
 * Deleted with its run.
 */
export const policyAnsweredCalls = pgTable(
  "policy_answered_calls",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    runId: uuid().notNull(),
    toolCallId: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.runId, t.toolCallId] }),
    foreignKey({
      name: "policy_answered_calls_run_fk",
      columns: [t.teamId, t.runId],
      foreignColumns: [runs.teamId, runs.id],
    }).onDelete("cascade"),
    check(
      "policy_answered_calls_tool_call_id",
      sql`char_length(${t.toolCallId}) BETWEEN 1 AND 128`,
    ),
  ],
);

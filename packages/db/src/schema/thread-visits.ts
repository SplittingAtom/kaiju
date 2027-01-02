import { foreignKey, index, pgTable, primaryKey, timestamp, uuid } from "drizzle-orm/pg-core";
import { teamMembers } from "./team-members.js";
import { teams } from "./teams.js";
import { threads } from "./threads.js";

/**
 * When a member last accessed a conversation (KOBE-1226): opened it, or wrote in it. One row per
 * member and thread, for the times in their Threads panel. A server rule spaces the writes, so the
 * time is right to a few minutes. Runs, scheduled ones included, never write it.
 *
 * When somebody opened a conversation is personal: read and written only under `withTeam()` and
 * always naming the acting member (never another member's row, the owner of a shared thread
 * included), and never audited. A team table going with the membership and with the thread, as
 * `folder-visits.ts`. No row = not accessed since this table came: nothing is known, and the panel
 * says so by showing the last activity instead.
 */
export const threadVisits = pgTable(
  "thread_visits",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: uuid().notNull(),
    threadId: uuid().notNull(),
    accessedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId, t.threadId] }),
    foreignKey({
      name: "thread_visits_member_fk",
      columns: [t.teamId, t.userId],
      foreignColumns: [teamMembers.teamId, teamMembers.userId],
    }).onDelete("cascade"),
    foreignKey({
      name: "thread_visits_thread_fk",
      columns: [t.teamId, t.threadId],
      foreignColumns: [threads.teamId, threads.id],
    }).onDelete("cascade"),
    // Deleting a thread looks its rows up.
    index("thread_visits_thread_idx").on(t.teamId, t.threadId),
  ],
);

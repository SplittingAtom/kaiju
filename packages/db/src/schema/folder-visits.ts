import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "./projects.js";
import { teamMembers } from "./team-members.js";
import { teams } from "./teams.js";

/**
 * What a member has seen of a shared folder (KOBE-1207, Shared Folders UI8): one row per member and
 * folder they opened, for the New and Updated marks. It names versions (`project_commits.seq`), not
 * times, without a key: retention may drop a version and the number still says what came after it.
 *
 * A visit starts when the member opens the folder and lasts a fixed time (a server rule). While it
 * lasts, the marks are what changed since `seen_seq`, so they stay to be read; after it, what
 * changed since `opened_seq`. The next opening moves `opened_seq` to `seen_seq`. So a visit writes
 * once, and its end needs no write.
 *
 * When somebody opened a folder is personal: read and written only under `withTeam()` and always
 * naming the acting member (never another member's row), and never audited. A team table going with
 * the membership and with the folder (`folder_id` names a `projects` row of kind `folder`, a server
 * rule, as in `attached-folders.ts`). No row = never opened: nothing is marked.
 */
export const folderVisits = pgTable(
  "folder_visits",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: uuid().notNull(),
    folderId: uuid().notNull(),
    /** The folder's version when the visit before this one started; 0 = it had none. */
    seenSeq: integer().notNull(),
    /** The folder's version when this visit started. */
    openedSeq: integer().notNull(),
    openedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId, t.folderId] }),
    foreignKey({
      name: "folder_visits_member_fk",
      columns: [t.teamId, t.userId],
      foreignColumns: [teamMembers.teamId, teamMembers.userId],
    }).onDelete("cascade"),
    foreignKey({
      name: "folder_visits_folder_fk",
      columns: [t.teamId, t.folderId],
      foreignColumns: [projects.teamId, projects.id],
    }).onDelete("cascade"),
    // Deleting a folder looks its rows up.
    index("folder_visits_folder_idx").on(t.teamId, t.folderId),
    check("folder_visits_seqs", sql`${t.seenSeq} >= 0 AND ${t.openedSeq} >= ${t.seenSeq}`),
  ],
);

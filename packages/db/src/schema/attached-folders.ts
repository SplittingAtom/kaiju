import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { projects } from "./projects.js";
import { teams } from "./teams.js";
import { threads } from "./threads.js";

// Shared folders attached to projects and conversations (KOBE-1208, Shared Folders section 6). Team
// tables. `folder_id` names a `projects` row of kind `folder`: a key cannot say that, so the server
// checks it when attaching and again when mounting. Rows are settings, not content: they go with
// the project, the conversation or the folder, and have no legal-hold guard (as
// `thread_connectors_off`). Schedules get their own table (KOBE-1215).

const teamRef = () =>
  uuid()
    .notNull()
    .references(() => teams.id, { onDelete: "cascade" });

/** Folders every conversation in a project reads (AT1). At most 10 per project: a server rule. */
export const projectAttachedFolders = pgTable(
  "project_attached_folders",
  {
    teamId: teamRef(),
    projectId: uuid().notNull(),
    folderId: uuid().notNull(),
    attachedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    attachedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.projectId, t.folderId] }),
    foreignKey({
      name: "project_attached_folders_project_fk",
      columns: [t.teamId, t.projectId],
      foreignColumns: [projects.teamId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "project_attached_folders_folder_fk",
      columns: [t.teamId, t.folderId],
      foreignColumns: [projects.teamId, projects.id],
    }).onDelete("cascade"),
    // "Used in", and whose sandboxes a saved change concerns.
    index("project_attached_folders_folder_idx").on(t.teamId, t.folderId),
    check("project_attached_folders_other", sql`${t.projectId} <> ${t.folderId}`),
  ],
);

/**
 * How a conversation got a folder: `owner` = its owner attached it (AT2, counts towards the 10);
 * `marked` = it started while the folder was marked Attach to new conversations (AT9, on top).
 */
export const THREAD_FOLDER_SOURCE_VALUES = ["owner", "marked"] as const;
export type ThreadFolderSource = (typeof THREAD_FOLDER_SOURCE_VALUES)[number];

/**
 * Folders attached to one conversation (AT2, AT9). Marked folders are written once, when the
 * conversation starts, so one its owner detaches stays detached. `attached_by` is null for them.
 */
export const threadAttachedFolders = pgTable(
  "thread_attached_folders",
  {
    teamId: teamRef(),
    threadId: uuid().notNull(),
    folderId: uuid().notNull(),
    source: text().$type<ThreadFolderSource>().notNull().default("owner"),
    attachedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    attachedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.threadId, t.folderId] }),
    foreignKey({
      name: "thread_attached_folders_thread_fk",
      columns: [t.teamId, t.threadId],
      foreignColumns: [threads.teamId, threads.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "thread_attached_folders_folder_fk",
      columns: [t.teamId, t.folderId],
      foreignColumns: [projects.teamId, projects.id],
    }).onDelete("cascade"),
    index("thread_attached_folders_folder_idx").on(t.teamId, t.folderId),
    check("thread_attached_folders_source", sql`${t.source} IN ('owner', 'marked')`),
  ],
);

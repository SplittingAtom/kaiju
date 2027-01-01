import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  jsonb,
  pgTable,
  primaryKey,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { teamMembers } from "./team-members.js";
import { teams } from "./teams.js";

/**
 * The Workspace Rail's sections as one member left them in one Workspace (KOBE-1129, WR-3): which
 * accordion sections are open and the share of the rail's height each open one has. A team
 * table: one member's own row per Workspace, going with the membership (composite key, cascade).
 * Read and written only under `withTeam()` and always naming the acting member (never another
 * member's row). It holds section ids (`projects`, `shared-folders`, `my-files`, `memory`,
 * `app:<app id>`) and numbers only: no file, note or conversation content. No row = the first-visit default.
 */
export interface WorkspaceRailLayoutValue {
  /** The open sections, in rail order. */
  readonly open: readonly string[];
  /** Each open section's share of the height (relative weights), by section id. */
  readonly sizes: Readonly<Record<string, number>>;
}

export const workspaceRailLayouts = pgTable(
  "workspace_rail_layouts",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: uuid().notNull(),
    layout: jsonb().$type<WorkspaceRailLayoutValue>().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId] }),
    foreignKey({
      name: "workspace_rail_layouts_member_fk",
      columns: [t.teamId, t.userId],
      foreignColumns: [teamMembers.teamId, teamMembers.userId],
    }).onDelete("cascade"),
    check(
      "workspace_rail_layouts_layout",
      sql`jsonb_typeof(${t.layout}) = 'object' AND octet_length(${t.layout}::text) <= 4096`,
    ),
  ],
);

export type WorkspaceRailLayoutRow = typeof workspaceRailLayouts.$inferSelect;

import { index, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { connectors } from "./connectors.js";
import { registrySkills } from "./registry.js";
import { teams } from "./teams.js";

/**
 * Site-wide (†), team-referencing: which Workspaces turned off each connector Catalog skill
 * (KOBE-1027; tenancy exception KOBE-1020/1027 in CLAUDE.md, user-approved 2026-12-20). A copy
 * of `team_skill_optouts` holding only the team id and the Workspace name: no reason, no member,
 * no other team data. Written only by the connector skill sync (each Workspace inside its own
 * `withTeam()`) and by Turn off / Turn on again, in the opt-out's transaction; read only by the
 * Site admin route of the connector skill's Catalog page. Every row goes with its skill, its
 * connector and its Workspace (and the Workspace deletion's settlement drops it before that).
 * Only `services/server/src/connectors/skill-sync/optout-summary.ts` names it
 * (`connector-skill-optout-summary.test.ts`).
 */
export const connectorSkillOptoutSummary = pgTable(
  "connector_skill_optout_summary",
  {
    skillId: uuid()
      .notNull()
      .references(() => registrySkills.id, { onDelete: "cascade" }),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    connectorId: uuid()
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    workspaceName: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.skillId, t.teamId] }),
    index("connector_skill_optout_summary_team_idx").on(t.teamId),
    index("connector_skill_optout_summary_connector_idx").on(t.connectorId, t.teamId),
  ],
);

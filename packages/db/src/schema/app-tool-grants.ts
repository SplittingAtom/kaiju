import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { PinnedTool } from "../connectors/snapshot.js";
import { users } from "./auth.js";
import { connectorUiResources, UI_RESOURCE_URI_MAX } from "./connector-ui-resources.js";
import { connectors, teamConnectors } from "./connectors.js";
import { teams } from "./teams.js";

/**
 * Team table (KOBE-642, app write grants): a team admin lets ONE MCP App (a pinned `ui://`
 * template of a connector) call ONE write tool of that connector under the browser principal.
 * Without a row an app may call read-only tools only. The row keeps what the admin approved: the
 * tool's pinned `inputSchema` hash and annotations, and the template's `pinned_hash`. A grant
 * whose stored values no longer match the pins is void and is deleted (re-approval with a changed
 * schema or annotations, a template re-pin); removing the tool's team enablement or the template
 * deletes it through the foreign keys.
 */
export const appToolGrants = pgTable(
  "app_tool_grants",
  {
    id: uuid().primaryKey().defaultRandom(),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    connectorId: uuid()
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    /** The app: the template's `ui://` URI. */
    templateUri: text().notNull(),
    /** The upstream tool name (MCP grammar). */
    toolName: text().notNull(),
    /** SHA-256 (hex) of the canonical JSON of the tool's pinned `input_schema` when granted. */
    inputSchemaSha256: text().notNull(),
    /** The tool's pinned annotations when granted. */
    annotations: jsonb().$type<PinnedTool["annotations"]>().notNull(),
    /** The template's `pinned_hash` when granted. */
    templatePinnedHash: text().notNull(),
    grantedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    grantedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("app_tool_grants_key").on(t.teamId, t.connectorId, t.templateUri, t.toolName),
    // Disabling the connector for the team removes its grants.
    foreignKey({
      name: "app_tool_grants_team_connector_fk",
      columns: [t.teamId, t.connectorId],
      foreignColumns: [teamConnectors.teamId, teamConnectors.connectorId],
    }).onDelete("cascade"),
    // A template that leaves the connector takes its grants with it.
    foreignKey({
      name: "app_tool_grants_template_fk",
      columns: [t.connectorId, t.templateUri],
      foreignColumns: [connectorUiResources.connectorId, connectorUiResources.uri],
    }).onDelete("cascade"),
    check(
      "app_tool_grants_template_uri",
      sql`char_length(${t.templateUri}) <= ${sql.raw(String(UI_RESOURCE_URI_MAX))} AND ${t.templateUri} ~ '^ui://[!-~]+$'`,
    ),
    check("app_tool_grants_tool_name", sql`${t.toolName} ~ '^[A-Za-z0-9_.-]{1,128}$'`),
    check("app_tool_grants_input_schema_sha256", sql`${t.inputSchemaSha256} ~ '^[0-9a-f]{64}$'`),
    check(
      "app_tool_grants_template_pinned_hash",
      sql`${t.templatePinnedHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "app_tool_grants_annotations",
      sql`jsonb_typeof(${t.annotations}) = 'object' AND octet_length(${t.annotations}::text) <= 4096`,
    ),
  ],
);

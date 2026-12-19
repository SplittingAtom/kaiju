import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import {
  CONNECTOR_SKILL_FRONTMATTER_MAX_BYTES,
  CONNECTOR_SKILL_NAME_MAX,
  CONNECTOR_SKILL_URI_MAX,
  type ConnectorSkillDeclineReason,
  type ConnectorSkillFile,
  type ConnectorSkillState,
  type ProposedConnectorSkill,
} from "../connectors/skills.js";
import { users } from "./auth.js";
import { connectors } from "./connectors.js";
import { registryVersions } from "./registry.js";

/**
 * Site-wide (†): the skills a connector lists (Skills over MCP, KOBE-1017 MS-B; spec
 * docs/specs/mcp-skills.md §5.4, §5.5). The refresh lists them through mcp-proxy with the
 * connector's probe credential (MS-8) and pins each one by its manifest: the URI, the
 * frontmatter and every file's `{uri, digest, size}`, hashed by Kaiju (`manifest_hash`). No file
 * bytes live here (fetched by digest into the blob store only when a Site admin opens the review,
 * MS-4). Like `connector_ui_resources`, a drifted row keeps the approved pin and carries the live
 * entry in `proposed`. No team data, no per-member content (MS-8); deleting the connector deletes
 * its rows.
 */
export const connectorSkills = pgTable(
  "connector_skills",
  {
    id: uuid().primaryKey().defaultRandom(),
    connectorId: uuid()
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    /** The skill's `SKILL.md` URI as listed (its identity on the connector). */
    uri: text().notNull(),
    /** The skill's own `name` (frontmatter), or its directory name for a malformed entry. */
    name: text().notNull(),
    /** The pinned frontmatter (empty for a declined entry with nothing pinnable). */
    frontmatter: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** The pinned manifest `[{uri, digest, size}]`, sorted by `uri`. */
    manifest: jsonb().$type<ConnectorSkillFile[]>().notNull().default([]),
    /** SHA-256 (hex) over `{uri, frontmatter, resources}` (§5.4); null only while declined. */
    manifestHash: text(),
    state: text().$type<ConnectorSkillState>().notNull().default("proposed"),
    /** On a drifted row: the live entry awaiting review, or why it cannot be pinned. */
    proposed: jsonb().$type<ProposedConnectorSkill>(),
    /** The Catalog version of the approved pin (MS-C); set on every approved skill. */
    approvedVersionId: uuid().references(() => registryVersions.id),
    /** Why Kaiju declines the entry (dynamic, too large, malformed); only while declined. */
    declinedReason: text().$type<ConnectorSkillDeclineReason>(),
    /** The Site admin who approved the pin (MS-C); null for rows the refresh listed. */
    pinnedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    /** The last listing that had it. */
    listedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("connector_skills_connector_uri").on(t.connectorId, t.uri),
    index("connector_skills_approved_version_idx").on(t.approvedVersionId),
    check(
      "connector_skills_uri",
      sql`char_length(${t.uri}) <= ${sql.raw(String(CONNECTOR_SKILL_URI_MAX))} AND ${t.uri} ~ '^[a-z][a-z0-9+.-]*://[!-~]+/SKILL[.]md$'`,
    ),
    check(
      "connector_skills_name",
      sql`char_length(${t.name}) BETWEEN 1 AND ${sql.raw(String(CONNECTOR_SKILL_NAME_MAX))}`,
    ),
    check(
      "connector_skills_state",
      sql`${t.state} IN ('proposed', 'approved', 'drifted', 'declined', 'rejected', 'gone')`,
    ),
    check(
      "connector_skills_manifest_hash",
      sql`(${t.manifestHash} IS NULL AND ${t.state} IN ('declined', 'gone')) OR ${t.manifestHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "connector_skills_frontmatter",
      sql`jsonb_typeof(${t.frontmatter}) = 'object' AND octet_length(${t.frontmatter}::text) <= ${sql.raw(String(CONNECTOR_SKILL_FRONTMATTER_MAX_BYTES * 2))}`,
    ),
    check("connector_skills_manifest", sql`jsonb_typeof(${t.manifest}) = 'array'`),
    // Nothing a Site admin never approved can be served: approved pins name their version.
    check(
      "connector_skills_approved",
      sql`${t.state} NOT IN ('approved', 'drifted') OR ${t.approvedVersionId} IS NOT NULL`,
    ),
    check(
      "connector_skills_proposed",
      sql`(${t.proposed} IS NULL) = (${t.state} <> 'drifted') AND (${t.proposed} IS NULL OR jsonb_typeof(${t.proposed}) = 'object')`,
    ),
    check(
      "connector_skills_declined",
      sql`(${t.state} = 'declined') = (${t.declinedReason} IS NOT NULL) AND (${t.declinedReason} IS NULL OR ${t.declinedReason} ~ '^[a-z_]{1,32}$')`,
    ),
  ],
);

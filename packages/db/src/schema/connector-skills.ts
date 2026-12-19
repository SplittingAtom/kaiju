import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  CONNECTOR_SKILL_FRONTMATTER_MAX_BYTES,
  CONNECTOR_SKILL_NAME_MAX,
  CONNECTOR_SKILL_URI_MAX,
  type ConnectorSkillDeclineReason,
  type ConnectorSkillFile,
  type ConnectorSkillReviewFile,
  type ConnectorSkillState,
  type ProposedConnectorSkill,
} from "../connectors/skills.js";
import { users } from "./auth.js";
import { connectors } from "./connectors.js";
import { registryVersions, scanVerdict } from "./registry.js";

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
    /**
     * The manifest a Site admin rejected (KOBE-1018, MS-C §6): the same manifest is not offered
     * again, a later change is. On an approved skill the approved version keeps serving.
     */
    rejectedHash: text(),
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
      "connector_skills_rejected",
      sql`(${t.rejectedHash} IS NULL OR ${t.rejectedHash} ~ '^[0-9a-f]{64}$') AND (${t.state} <> 'rejected' OR ${t.rejectedHash} IS NOT NULL)`,
    ),
    check(
      "connector_skills_declined",
      sql`(${t.state} = 'declined') = (${t.declinedReason} IS NOT NULL) AND (${t.declinedReason} IS NULL OR ${t.declinedReason} ~ '^[a-z_]{1,32}$')`,
    ),
  ],
);

/**
 * Site-wide (†): a Site admin's review of one connector skill manifest (KOBE-1018, MS-C; spec
 * mcp-skills §5.6, §6, MS-4). Opening the review fetches every file of that manifest once through
 * mcp-proxy with the connector's admin credential, verifies size, digest and the `SKILL.md`
 * frontmatter, stores each file's bytes in the catalog object store by its SHA-256 and the
 * canonical package zip by its package hash, and scans the package. This row records what was
 * fetched (paths, URIs, digests, sizes, whether each is text), the package and the scan; never
 * the content. Approve and reject name `manifest_hash`. A scan that did not finish leaves `scan`
 * null: not approvable until it is scanned again.
 */
export const connectorSkillReviews = pgTable(
  "connector_skill_reviews",
  {
    id: uuid().primaryKey().defaultRandom(),
    connectorSkillId: uuid()
      .notNull()
      .references(() => connectorSkills.id, { onDelete: "cascade" }),
    /** The reviewed manifest (`connector_skills.manifest_hash` or a drifted row's proposal). */
    manifestHash: text().notNull(),
    /** `[{path, uri, digest, size, text}]`, sorted by path; bytes in the object store by digest. */
    files: jsonb().$type<ConnectorSkillReviewFile[]>().notNull(),
    /** SHA-256 (hex) of the canonical zip of the fetched files, as fetched. */
    packageHash: text().notNull(),
    packageStorageKey: text().notNull(),
    packageSizeBytes: integer().notNull(),
    /** The scan as a catalog version stores it; null while not scanned (busy or incomplete). */
    scan: jsonb().$type<Record<string, unknown>>(),
    verdict: scanVerdict(),
    fetchedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    fetchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    scannedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    unique("connector_skill_reviews_manifest").on(t.connectorSkillId, t.manifestHash),
    index("connector_skill_reviews_fetched_by_idx").on(t.fetchedBy),
    check("connector_skill_reviews_hash", sql`${t.manifestHash} ~ '^[0-9a-f]{64}$'`),
    check("connector_skill_reviews_package_hash", sql`${t.packageHash} ~ '^[0-9a-f]{64}$'`),
    check("connector_skill_reviews_files", sql`jsonb_typeof(${t.files}) = 'array'`),
    check("connector_skill_reviews_size", sql`${t.packageSizeBytes} > 0`),
    check(
      "connector_skill_reviews_scan",
      sql`(${t.scan} IS NULL) = (${t.verdict} IS NULL) AND (${t.scan} IS NULL) = (${t.scannedAt} IS NULL)
        AND (${t.scan} IS NULL OR jsonb_typeof(${t.scan}) = 'object')`,
    ),
  ],
);

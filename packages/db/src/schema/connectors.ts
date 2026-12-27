import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { PinnedTool } from "../connectors/snapshot.js";
import type { ExcludedTool } from "../connectors/param-headers.js";
import { PROTOCOL_DISCOVER_MAX_BYTES, type ProtocolEra } from "../connectors/protocol.js";
import type { ConnectorToolExposure } from "@kaiju/protocol";
import { users } from "./auth.js";
import { teams } from "./teams.js";

// MCP connectors (spec D6, D27, §5.4). Site admins register remote (Streamable HTTP) servers
// and Kaiju pins each tool (`connectors`, site-wide); team admins enable a connector for their
// team with an exposure (`team_connectors`, a team table). The MCP proxy (KOBE-58) lists and calls
// only pinned tools of connectors enabled in the caller's team. This is the minimal model the proxy
// core needs; KOBE-59 (registry, pinning, drift), KOBE-60 (enablement UI) and KOBE-61 (grants) add
// their columns and tables.

/** `none`: no credential; `oauth` / `api_key`: the user's own grant (KOBE-61). */
export const connectorAuthKind = pgEnum("connector_auth_kind", ["oauth", "api_key", "none"]);
export type ConnectorAuthKind = (typeof connectorAuthKind.enumValues)[number];

/**
 * Whose credential an `api_key` connector uses (KOBE-303): `member`, each member's own key (D27);
 * `site`, one site-wide key a site admin sets (`connector_site_keys`), never both.
 */
export const CONNECTOR_CREDENTIAL_SOURCES = ["member", "site"] as const;
export type ConnectorCredentialSource = (typeof CONNECTOR_CREDENTIAL_SOURCES)[number];

/** `disabled`: kept registered, but offered to no team (calls are refused). */
export const connectorStatus = pgEnum("connector_status", ["active", "disabled"]);
export type ConnectorStatus = (typeof connectorStatus.enumValues)[number];

/** D27 exposure: `read_only` = tools with `readOnlyHint: true`; `custom` = `enabled_tools`. */
export const connectorExposure = pgEnum("connector_exposure", ["read_only", "all", "custom"]);
export type ConnectorExposureKind = (typeof connectorExposure.enumValues)[number];

/**
 * Same grammar as `connectorNameSchema` in @kaiju/protocol: lowercase `[a-z0-9]` runs joined by a
 * single `-` or `_` (so Pi's `mcp__<server>__<tool>` names split unambiguously), at most 64.
 */
export const CONNECTOR_NAME_PATTERN = "^[a-z0-9]+([-_][a-z0-9]+)*$";

/** Longest connector URL / icon URL the registry stores. */
export const CONNECTOR_URL_MAX = 2048;

/**
 * KOBE-656: the origins an MCP App of a connector may open without asking (`ui/open-link`): https
 * only, a lowercase host with an optional leading `*.` (any subdomain, never the bare domain) and
 * an optional port, no path. At most {@link LINK_ORIGINS_MAX}; the same pattern in JS and SQL.
 */
export const LINK_ORIGIN_PATTERN =
  "^https://(\\*\\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:[0-9]{1,5})?$";
export const LINK_ORIGINS_MAX = 32;
/** One origin's length cap (a host is at most 253 characters). */
export const LINK_ORIGIN_MAX_LENGTH = 300;
/** The pattern without its anchors, for the SQL check over the joined list. */
const LINK_ORIGIN_BODY = LINK_ORIGIN_PATTERN.slice(1, -1);

/**
 * Built-in connectors hosted by Kaiju itself (KOBE-618, spec kobe-admin-mcp §3): `kaiju`, the Kaiju
 * MCP server (docs and admin tools; `kobe` until KOBE-826 renamed it with a data migration), and
 * `git` (below). Its row is seeded by the server at start
 * ({@link seedKaijuBuiltinConnector}); the MCP proxy routes it to the server's internal listener,
 * never to its URL, which only marks the row (a check ties the two together, so no registered
 * connector can carry the internal URL and no built-in can point anywhere else).
 */
export const BUILTIN_CONNECTORS = ["kaiju", "git"] as const;
export type BuiltinConnector = (typeof BUILTIN_CONNECTORS)[number];

/**
 * The `kaiju` row's fixed id, the same on every site ("kobe" in hex, then a v4-shaped tail, kept
 * across the rename), so replicas seed one row and the MCP proxy can route it without asking.
 */
export const KAIJU_BUILTIN_CONNECTOR_ID = "6b6f6265-0000-4000-8000-000000000001";

/** The `kaiju` row's URL: a marker in the reserved `.internal` zone, never fetched. */
export const KAIJU_BUILTIN_CONNECTOR_URL = "http://kaiju-server.internal/internal/v1/mcp/kaiju";

/**
 * The `git` built-in (KOBE-762, owner decision 2026-11-22): the git host tools as their own
 * connector, so the Kaiju MCP switch and the Kaiju connector's thread toggle never reach them; the
 * Site's Git switch and each connection's settings are their ceiling. Fixed id ("kobe" in hex,
 * tail 2) and an internal marker URL, as for `kaiju`.
 */
export const GIT_BUILTIN_CONNECTOR_ID = "6b6f6265-0000-4000-8000-000000000002";
export const GIT_BUILTIN_CONNECTOR_URL = "http://kaiju-server.internal/internal/v1/mcp/git";

/**
 * Site switch of the Kaiju MCP server (`site_settings`, spec §6, KA5): `off` (no `kaiju` connector),
 * `docs` (docs tools only; the default, also when unset or unreadable), `admin` (docs plus the
 * admin tools each team turns on).
 */
export const KAIJU_MCP_MODE_KEY = "kaiju_mcp.mode";
export const KAIJU_MCP_MODES = ["off", "docs", "admin"] as const;
export type KaijuMcpMode = (typeof KAIJU_MCP_MODES)[number];
export const KAIJU_MCP_MODE_DEFAULT: KaijuMcpMode = "docs";

/**
 * Team switch (`teams.settings`, spec §6, KA5): `docs` (default), `read` (admin reads), or
 * `read_write` (admin reads and writes). Only honoured while the site switch is `admin`.
 */
export const KAIJU_MCP_TEAM_SETTING = "kaiju_mcp.admin";
export const KAIJU_MCP_TEAM_LEVELS = ["docs", "read", "read_write"] as const;
export type KaijuMcpTeamLevel = (typeof KAIJU_MCP_TEAM_LEVELS)[number];
export const KAIJU_MCP_TEAM_LEVEL_DEFAULT: KaijuMcpTeamLevel = "docs";

/** The site switch from its stored text: anything but a known mode is the default. */
export function parseKaijuMcpMode(value: string | null | undefined): KaijuMcpMode {
  return (KAIJU_MCP_MODES as readonly string[]).includes(value ?? "")
    ? (value as KaijuMcpMode)
    : KAIJU_MCP_MODE_DEFAULT;
}

/**
 * The Kaiju settings keys before the rename (KOBE-826 review L3), for one release (KOBE-754).
 * Migration 0260 moved every stored value to the new key, and this release's writers delete the
 * old key whenever they write the new one, so an old key present was written by a server pod of
 * the release before the rename during the rolling upgrade, after the migration: it is the newer
 * value, and readers take it first.
 */
export const PRE_RENAME_KAIJU_SETTING_KEYS = {
  "kaiju_mcp.mode": "kobe_mcp.mode",
  "kaiju_mcp.reads_per_minute": "kobe_mcp.reads_per_minute",
  "kaiju_mcp.writes_per_hour": "kobe_mcp.writes_per_hour",
  "kaiju_mcp.admin": "kobe_mcp.admin",
} as const;
export type KaijuSettingKey = keyof typeof PRE_RENAME_KAIJU_SETTING_KEYS;

/** A Kaiju setting key's pre-rename name (read first, deleted on write; one release). */
export const preRenameKey = (key: KaijuSettingKey): string => PRE_RENAME_KAIJU_SETTING_KEYS[key];

/** The site setting `key` as stored: its pre-rename key's value first (see above), then its own. */
export const siteSettingValue = (key: KaijuSettingKey) => sql`COALESCE(
  (SELECT s.value FROM public.site_settings s WHERE s.key = ${preRenameKey(key)}),
  (SELECT s.value FROM public.site_settings s WHERE s.key = ${key}))`;

/** The team switch from `teams.settings`: anything but a known level is the default. */
export function parseKaijuMcpTeamLevel(settings: unknown): KaijuMcpTeamLevel {
  const record =
    typeof settings === "object" && settings !== null ? (settings as Record<string, unknown>) : {};
  const valid = (v: unknown): v is KaijuMcpTeamLevel =>
    typeof v === "string" && (KAIJU_MCP_TEAM_LEVELS as readonly string[]).includes(v);
  const before = record[preRenameKey("kaiju_mcp.admin")];
  if (valid(before)) return before;
  const value = record[KAIJU_MCP_TEAM_SETTING];
  return valid(value) ? value : KAIJU_MCP_TEAM_LEVEL_DEFAULT;
}

/** Site-wide (†): the connector registry (site admins, D6). */
export const connectors = pgTable(
  "connectors",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Pi server name (`mcp__<name>__<tool>`); unique, also after `-` → `_` (Pi treats them alike). */
    name: text().notNull(),
    /** Streamable HTTP endpoint (D27: remote only, no stdio). */
    url: text().notNull(),
    authKind: connectorAuthKind().notNull().default("none"),
    /** KOBE-303: `site` only for `api_key` connectors; then members never use their own keys. */
    credentialSource: text().$type<ConnectorCredentialSource>().notNull().default("member"),
    status: connectorStatus().notNull().default("active"),
    /** Optional https icon URL (KOBE-100); the admin UI renders it as an image. */
    iconUrl: text(),
    /** The site admin who registered it (KOBE-100); null for rows older than that. */
    createdBy: uuid().references(() => users.id),
    /**
     * Soft delete (KOBE-100): a removed connector that teams still reference stays as a disabled
     * row (their `team_connectors` rows are kept for the later wiring) and leaves the registry list.
     */
    deletedAt: timestamp({ withTimezone: true }),
    /**
     * KOBE-656: origins its MCP Apps may open directly with `ui/open-link` (after a user gesture);
     * any other https URL asks the member first. Set by site admins next to the template pins.
     */
    linkOrigins: text()
      .array()
      .$type<string[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Pinned `tools/list` snapshot: an array of {@link PinnedTool} (validated on read). */
    toolsSnapshot: jsonb().$type<PinnedTool[]>().notNull().default([]),
    /**
     * Tools the last pin or refresh left out of the snapshot, each with why (KOBE-1013: invalid
     * `x-mcp-header` declarations): an array of {@link ExcludedTool}, shown to site admins.
     */
    toolsExcluded: jsonb().$type<ExcludedTool[]>().notNull().default([]),
    /** SHA-256 over the whole snapshot (KOBE-59 drift detection), when pinned. */
    toolsHash: text(),
    /**
     * The site admin who last pinned or re-approved the tools (KOBE-431): the periodic refresh of a
     * connector that needs a credential probes with this admin's own key, never a member's.
     */
    pinnedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    /** Why the last periodic refresh was skipped (a probe failure code); null after a good one. */
    refreshSkipped: text(),
    /** When the periodic refresh last probed the connector (skipped or not). */
    refreshedAt: timestamp({ withTimezone: true }),
    /**
     * How its tools were pinned (KOBE-433): 1, before tools pinned their MCP Apps template
     * reference (`ui`); 2, since. Only a version-1 snapshot adopts a `ui` reference silently, once,
     * on its first refresh; afterwards a tool that starts naming a template drifts.
     */
    pinVersion: integer().notNull().default(1),
    /**
     * Why the last refresh did not check the MCP Apps templates (KOBE-433 review NEW-2), while the
     * tools were checked; null after a pass that checked them. Shown to site admins.
     */
    templatesSkipped: text(),
    /**
     * Why the last refresh did not list the connector's skills (KOBE-1017, Skills over MCP:
     * `auth_required`, `rpc_error`, an outdated proxy, a failed write), while the tools were
     * checked; null after a pass that listed them or had none to list. The pins stay as they were.
     */
    skillsSkipped: text(),
    /**
     * Why the last refresh did not list the connector's prompts (KOBE-988: `auth_required`,
     * `rpc_error`, an outdated proxy, a failed write), while the tools were checked; null after a
     * pass that listed them or had none to list. The pins stay as they were.
     */
    promptsSkipped: text(),
    /**
     * The MCP protocol its server was last seen speaking (KOBE-1012): era (`modern` 2026-07-28 or
     * `legacy` 2025-era), negotiated version, and the modern era's `server/discover` result
     * (capped at 16 KiB). Written by the pinning probe and the refresh; calls start from it.
     * Null before the first probe since KOBE-1012, and cleared when the URL changes.
     */
    protocolEra: text().$type<ProtocolEra>(),
    protocolVersion: text(),
    protocolDiscover: jsonb().$type<Record<string, unknown>>(),
    /**
     * A call found the stored protocol stale (KOBE-1012): when the proxy asked for a re-probe;
     * the refresh job re-probes the connector soon and clears it.
     */
    protocolRecheckAt: timestamp({ withTimezone: true }),
    /**
     * Built-in connector hosted by Kaiju (KOBE-618): `kaiju` or `git`, or NULL for a registered
     * remote server.
     * A built-in row has no credential, no pinned snapshot, and is skipped by the probe, pinning,
     * the periodic refresh and drift: its tools come from Kaiju's own catalog.
     */
    builtin: text().$type<BuiltinConnector>(),
    /**
     * The OAuth client Kaiju registered at the connector's authorization server (dynamic client
     * registration, KOBE-784): issuer, redirect URI, client id and secret as KOBE-107 envelope
     * text bound to the connector and its URL. One per connector (for Kaiju's one redirect URI),
     * reused by every member's connect flow; cleared when the URL or auth kind changes. Never
     * returned by any API.
     */
    oauthClient: text(),
    /**
     * KOBE-986 (EL-2): "Let this connector ask members for input". Off: mcp-proxy does not declare
     * the elicitation capability to its server, so it cannot ask. Site admins; audited.
     */
    elicitationEnabled: boolean().notNull().default(true),
    /**
     * KOBE-1067: how its tools reach the model, `auto` (deferred above the threshold in
     * @kaiju/protocol `connector-tool-exposure.ts`), `direct` or `deferred`. Site admins; audited.
     */
    toolExposure: text().$type<ConnectorToolExposure>().notNull().default("auto"),
    /**
     * KOBE-1119 (RS-1, CR-1): "Let agents read this connector's resources". Off by default; a Site
     * admin turns it on. Workspaces that enable the connector get resources unless their admin
     * turns them off (`team_connectors.resources_enabled`, CR-3). Audited.
     */
    resourcesEnabled: boolean().notNull().default(false),
    /**
     * KOBE-1119: how many resources the last check listed (count only, at most 20 pages), or NULL
     * before the first check; shown with the switch ("37 listed, 2 templates").
     */
    resourcesListed: integer(),
    /** KOBE-1119: why the last check did not list the resource templates (the stored ones stay). */
    resourcesSkipped: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("connectors_name_key").on(t.name),
    // Pi counts names that differ only in `-` / `_` as the same server.
    uniqueIndex("connectors_server_segment_key").on(sql`replace(${t.name}, '-', '_')`),
    check(
      "connectors_name",
      sql`char_length(${t.name}) <= 64 AND ${t.name} ~ '${sql.raw(CONNECTOR_NAME_PATTERN)}'`,
    ),
    check(
      "connectors_url",
      sql`char_length(${t.url}) <= 2048 AND ${t.url} ~ '^https?://[^[:space:]]+$'`,
    ),
    check(
      "connectors_icon_url",
      sql`${t.iconUrl} IS NULL OR (char_length(${t.iconUrl}) <= 2048 AND ${t.iconUrl} ~ '^https://[^[:space:]]+$')`,
    ),
    check("connectors_tools_snapshot", sql`jsonb_typeof(${t.toolsSnapshot}) = 'array'`),
    check("connectors_tools_excluded", sql`jsonb_typeof(${t.toolsExcluded}) = 'array'`),
    check(
      "connectors_tools_hash",
      sql`${t.toolsHash} IS NULL OR ${t.toolsHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check("connectors_credential_source", sql`${t.credentialSource} IN ('member', 'site')`),
    check(
      "connectors_site_key_api_key",
      sql`${t.credentialSource} = 'member' OR ${t.authKind} = 'api_key'`,
    ),
    check("connectors_pin_version", sql`${t.pinVersion} IN (1, 2)`),
    check(
      "connectors_templates_skipped",
      sql`${t.templatesSkipped} IS NULL OR ${t.templatesSkipped} ~ '^[a-z_]{1,32}$'`,
    ),
    check(
      "connectors_skills_skipped",
      sql`${t.skillsSkipped} IS NULL OR ${t.skillsSkipped} ~ '^[a-z_]{1,32}$'`,
    ),
    check(
      "connectors_prompts_skipped",
      sql`${t.promptsSkipped} IS NULL OR ${t.promptsSkipped} ~ '^[a-z_]{1,32}$'`,
    ),
    uniqueIndex("connectors_builtin_key")
      .on(t.builtin)
      .where(sql`${t.builtin} IS NOT NULL`),
    check(
      "connectors_builtin",
      sql`${t.builtin} IS NULL OR (((${t.builtin} = 'kaiju' AND ${t.id} = '${sql.raw(KAIJU_BUILTIN_CONNECTOR_ID)}'::uuid) OR (${t.builtin} = 'git' AND ${t.id} = '${sql.raw(GIT_BUILTIN_CONNECTOR_ID)}'::uuid)) AND ${t.authKind} = 'none' AND ${t.credentialSource} = 'member' AND ${t.toolsHash} IS NULL AND ${t.toolsSnapshot} = '[]'::jsonb)`,
    ),
    // Only a built-in carries an internal URL, each its own, and a built-in carries nothing else.
    check(
      "connectors_builtin_url",
      sql`CASE WHEN ${t.builtin} IS NULL THEN ${t.url} NOT IN ('${sql.raw(KAIJU_BUILTIN_CONNECTOR_URL)}', '${sql.raw(GIT_BUILTIN_CONNECTOR_URL)}') WHEN ${t.builtin} = 'kaiju' THEN ${t.url} = '${sql.raw(KAIJU_BUILTIN_CONNECTOR_URL)}' WHEN ${t.builtin} = 'git' THEN ${t.url} = '${sql.raw(GIT_BUILTIN_CONNECTOR_URL)}' ELSE false END`,
    ),
    check(
      "connectors_oauth_client",
      sql`${t.oauthClient} IS NULL OR (${t.oauthClient} ~ '^e1\\.[A-Za-z0-9_.-]+$' AND char_length(${t.oauthClient}) <= 16384)`,
    ),
    check(
      "connectors_link_origins",
      sql`cardinality(${t.linkOrigins}) <= ${sql.raw(String(LINK_ORIGINS_MAX))} AND array_position(${t.linkOrigins}, NULL) IS NULL AND char_length(array_to_string(${t.linkOrigins}, '')) <= ${sql.raw(String(LINK_ORIGINS_MAX * LINK_ORIGIN_MAX_LENGTH))} AND (cardinality(${t.linkOrigins}) = 0 OR (array_ndims(${t.linkOrigins}) = 1 AND array_to_string(${t.linkOrigins}, chr(10)) ~ ('^${sql.raw(LINK_ORIGIN_BODY)}(' || chr(10) || '${sql.raw(LINK_ORIGIN_BODY)})*$')))`,
    ),
    check(
      "connectors_protocol",
      sql`(${t.protocolEra} IS NULL AND ${t.protocolVersion} IS NULL AND ${t.protocolDiscover} IS NULL) OR (${t.protocolEra} IN ('modern', 'legacy') AND ${t.protocolVersion} IS NOT NULL AND ${t.protocolVersion} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND (${t.protocolDiscover} IS NULL OR (${t.protocolEra} = 'modern' AND jsonb_typeof(${t.protocolDiscover}) = 'object' AND octet_length(${t.protocolDiscover}::text) <= ${sql.raw(String(PROTOCOL_DISCOVER_MAX_BYTES * 2))})))`,
    ),
    check("connectors_tool_exposure", sql`${t.toolExposure} IN ('auto', 'direct', 'deferred')`),
    check(
      "connectors_resources_listed",
      sql`${t.resourcesListed} IS NULL OR ${t.resourcesListed} >= 0`,
    ),
    check(
      "connectors_resources_skipped",
      sql`${t.resourcesSkipped} IS NULL OR ${t.resourcesSkipped} ~ '^[a-z_]{1,32}$'`,
    ),
    check(
      "connectors_refresh_skipped",
      sql`${t.refreshSkipped} IS NULL OR ${t.refreshSkipped} ~ '^[a-z_]{1,32}$'`,
    ),
  ],
);

/**
 * Team table: connectors a team enabled (D27: off by default, so no row = not enabled) and their
 * exposure. `enabled_tools` (Pi tool names) applies to `custom` exposure only.
 */
export const teamConnectors = pgTable(
  "team_connectors",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    connectorId: uuid()
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    exposure: connectorExposure().notNull().default("read_only"),
    enabledTools: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    enabledBy: uuid()
      .notNull()
      .references(() => users.id),
    enabledAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /**
     * KOBE-934: whether members without a grant in this team may use their own Site credential
     * (`member_connector_credentials`) for this connector. Off: a team grant is required, with no
     * fallback. A team admin's switch; on by default.
     */
    memberSiteCredentials: boolean().notNull().default(true),
    /**
     * KOBE-988: the connector's prompts (by name) this team offers its members as slash commands.
     * Off by default (empty); only Site-approved prompts are ever offered, whatever is listed here.
     */
    enabledPrompts: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * KOBE-1119 (RS-1, CR-3): whether agents in this team may list and read the connector's
     * resources while its Site switch is on. On by default; a Workspace admin can turn it off.
     */
    resourcesEnabled: boolean().notNull().default(true),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.connectorId] }),
    check("team_connectors_enabled_tools", sql`cardinality(${t.enabledTools}) <= 1000`),
    check("team_connectors_enabled_prompts", sql`cardinality(${t.enabledPrompts}) <= 200`),
  ],
);

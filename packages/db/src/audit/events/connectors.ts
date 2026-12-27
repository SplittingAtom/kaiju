import { z } from "zod";
import { CONNECTOR_TOOL_EXPOSURES } from "@kaiju/protocol";
import { PARAM_HEADER_FAULTS } from "../../connectors/param-headers.js";
import { MCP_TOOL_NAME_PATTERN } from "../../connectors/snapshot.js";
import { PROTOCOL_ERAS, PROTOCOL_VERSION_PATTERN } from "../../connectors/protocol.js";
import {
  CONNECTOR_SKILL_DECLINE_REASONS,
  CONNECTOR_SKILL_NAME_MAX,
  CONNECTOR_SKILL_URI_PATTERN,
  CONNECTORS_SKILLS_MAX_EVENT,
} from "../../connectors/skills.js";
import { CONNECTOR_PROMPTS_MAX, CONNECTOR_PROMPT_NAME_PATTERN } from "../../connectors/prompts.js";
import { UI_RESOURCE_FAILURES } from "../../connectors/ui-resources.js";
import { UI_RESOURCE_PLACEMENTS } from "../../schema/connector-ui-resources.js";
import { catalogName, count, event, id, uiUri, type AuditEventDef } from "./fragments.js";

const skillName = z.string().min(1).max(CONNECTOR_SKILL_NAME_MAX);
const promptName = z.string().regex(CONNECTOR_PROMPT_NAME_PATTERN);
const promptNames = z.array(promptName).max(CONNECTOR_PROMPTS_MAX);
const skillUri = z.string().max(2048).regex(CONNECTOR_SKILL_URI_PATTERN);
const manifestHash = z.string().regex(/^[0-9a-f]{64}$/);
const skillVerdict = z.enum(["pass", "caution", "block"]);

export const CONNECTORS_EVENTS = {
  // ── connectors: the site registry (KOBE-100); ids, names and field names, never URLs or credentials ──
  /** A site admin registered an MCP server. */
  "mcp.connector.registered": event("site", {
    connectorId: id,
    name: z.string().max(64),
    authKind: z.enum(["none", "api_key", "oauth"]),
  }),
  /** A site admin edited a connector; `changed` names the fields, values are not recorded. */
  "mcp.connector.updated": event("site", {
    connectorId: id,
    name: z.string().max(64),
    changed: z
      .array(z.enum(["name", "url", "iconUrl", "authKind", "status", "credentialSource"]))
      .max(6),
    /**
     * The name before a rename the system made (KOBE-826: migration 0260 moved a registered
     * `kaiju` or `kaiju-git` out of the built-ins' way); absent on admins' edits.
     */
    previousName: z.string().max(64).optional(),
  }),
  /** A site admin removed a connector; `soft` when teams still used it (kept disabled). */
  "mcp.connector.removed": event("site", {
    connectorId: id,
    name: z.string().max(64),
    soft: z.boolean(),
    teams: z.number().int().nonnegative(),
    /** KOBE-454: whether a sealed site key was destroyed with it, and how many member grants. */
    siteKeyDropped: z.boolean().optional(),
    grants: z.number().int().nonnegative().optional(),
    /** KOBE-1019: its Catalog skills archived with it (MS-1); their installs leave by the sync. */
    skillsArchived: z.number().int().nonnegative().optional(),
  }),
  /**
   * Kaiju probed a connector and pinned its tools (KOBE-101); the hash covers all pinned tools.
   * `templates`: the MCP Apps `ui://` templates pinned with them and Kaiju's SHA-256 of each
   * (KOBE-433); URIs and hashes only, never the template.
   */
  "mcp.connector.pinned": event("site", {
    connectorId: id,
    name: z.string().max(64),
    tools: z.number().int().nonnegative(),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    templates: z
      .array(z.strictObject({ uri: uiUri, sha256: z.string().regex(/^[0-9a-f]{64}$/) }))
      .max(64)
      .optional(),
    /**
     * KOBE-1013: tools left out for invalid `x-mcp-header` declarations (names and the reason;
     * at most the first 100).
     */
    excluded: z
      .array(
        z.strictObject({
          name: z.string().regex(MCP_TOOL_NAME_PATTERN),
          reason: z.enum(PARAM_HEADER_FAULTS),
        }),
      )
      .max(100)
      .optional(),
  }),
  // ── connectors: team enablement (KOBE-104); names and Pi tool names, never URLs or credentials ──
  /** A team admin enabled a connector for the team, changed its exposure or tick list, or disabled it. */
  "mcp.connector.team_changed": event("team", {
    connectorId: id,
    name: z.string().max(64),
    change: z.enum(["enabled", "exposure_changed", "disabled", "member_site_credentials"]),
    exposure: z.enum(["read_only", "all", "custom"]).optional(),
    /** KOBE-934: the team's switch "Members may use their Site credential", when it changed. */
    memberSiteCredentials: z.boolean().optional(),
    /** The custom tick list (Pi tool names); empty unless exposure is custom. */
    tools: z.array(z.string().max(256)).max(1000).optional(),
  }),
  /**
   * The periodic refresh found a connector's live tools differ from its pins (KOBE-102): `changed`
   * and `added` tools are now disabled pending re-approval, `removed` ones are no longer offered.
   * Tool names only, never descriptions or schemas. Written by the system actor; KOBE-103 reads it.
   * `templates` (KOBE-433): the same for the connector's MCP Apps `ui://` templates, by URI, and
   * `invalid`: live templates that cannot be pinned, with the failure code.
   */
  "mcp.connector.drift": event("site", {
    connectorId: id,
    name: z.string().max(64),
    changed: z.array(z.string().max(128)).max(500),
    added: z.array(z.string().max(128)).max(500),
    removed: z.array(z.string().max(128)).max(500),
    templates: z
      .strictObject({
        changed: z.array(uiUri).max(64),
        added: z.array(uiUri).max(64),
        removed: z.array(uiUri).max(64),
        /** Live templates that cannot be pinned (newly so), with the reason (review HIGH-2). */
        invalid: z
          .array(z.strictObject({ uri: uiUri, reason: z.enum(UI_RESOURCE_FAILURES) }))
          .max(64)
          .optional(),
      })
      .optional(),
    /**
     * Skills over MCP (KOBE-1017, spec mcp-skills §5.5): the connector's listed skills that
     * changed (the approved version keeps serving until a Site admin re-approves, MS-3), are new
     * (waiting for review), or are gone (confirmed with `skills/get`). Skill names only.
     */
    skills: z
      .strictObject({
        changed: z.array(skillName).max(CONNECTORS_SKILLS_MAX_EVENT),
        added: z.array(skillName).max(CONNECTORS_SKILLS_MAX_EVENT),
        removed: z.array(skillName).max(CONNECTORS_SKILLS_MAX_EVENT),
      })
      .optional(),
  }),
  /**
   * A recipient was handled for one drift event (KOBE-103): `driftSeq` is the `mcp.connector.drift`
   * row. `emailed: false` when the per-connector, per-recipient rate limit suppressed the email.
   * Ids and counts only: no address, no tool names. Also the dedupe and rate-limit record.
   */
  "mcp.connector.drift_notified": event("site", {
    connectorId: id,
    driftSeq: z.number().int().positive(),
    recipientId: id,
    emailed: z.boolean(),
    /** KOBE-431: `skipped` for a refresh-skip event (rate-limited apart from drift); absent = drift. */
    kind: z.enum(["drift", "skipped", "templates_skipped"]).optional(),
  }),
  /** A site admin re-approved drifted tools (KOBE-102); they are offered again. */
  "mcp.connector.reapproved": event("site", {
    connectorId: id,
    name: z.string().max(64),
    tools: z.array(z.string().max(128)).max(500),
    /** MCP Apps templates approved (KOBE-434): URI and Kaiju's SHA-256 of the approved bytes. */
    templates: z
      .array(z.strictObject({ uri: uiUri, sha256: z.string().regex(/^[0-9a-f]{64}$/) }))
      .max(64)
      .optional(),
  }),
  /**
   * A site admin set where a pinned template's app opens (KOBE-531, MA3 as amended 2026-10-31):
   * the previous and the new placement. Not part of the pin; recorded only when it changes.
   */
  "mcp.connector.template_placement_set": event("site", {
    connectorId: id,
    name: z.string().max(64),
    uri: uiUri,
    previous: z.enum(UI_RESOURCE_PLACEMENTS),
    placement: z.enum(UI_RESOURCE_PLACEMENTS),
  }),
  /**
   * A site admin set the origins a connector's MCP Apps may open without asking (KOBE-656): the
   * whole new list. Recorded only when it changes.
   */
  /**
   * KOBE-986 (EL-2): a site admin turned "Let this connector ask members for input" on or off;
   * off, Kaiju does not declare the elicitation capability to the connector's server.
   */
  "mcp.connector.elicitation_set": event("site", {
    connectorId: id,
    name: z.string().max(64),
    enabled: z.boolean(),
  }),
  /**
   * KOBE-1067: a site admin set how a connector's tools reach the model (`auto`, `direct`,
   * `deferred`); recorded only on a change.
   */
  "mcp.connector.tool_exposure_set": event("site", {
    connectorId: id,
    name: z.string().max(64),
    previous: z.enum(CONNECTOR_TOOL_EXPOSURES),
    toolExposure: z.enum(CONNECTOR_TOOL_EXPOSURES),
  }),
  "mcp.connector.link_origins_set": event("site", {
    connectorId: id,
    name: z.string().max(64),
    origins: z.array(z.string().max(300)).max(32),
  }),
  /**
   * Which credential probes a connector's `tools/list` (KOBE-431): the connector's site-wide key
   * (KOBE-303), the own key of the site admin `adminId`, that admin's own OAuth access token for
   * an `oauth` connector (`admin_oauth`, KOBE-784), or none. Never a member's key, never the
   * value. Recorded on every pin by an admin, and by the periodic refresh when its choice changes.
   */
  "mcp.connector.probe_credential": event("site", {
    connectorId: id,
    name: z.string().max(64),
    purpose: z.enum(["pin", "refresh"]),
    credential: z.enum(["site_key", "admin_key", "admin_oauth", "none"]),
    adminId: id.optional(),
  }),
  /**
   * A probe found a connector's server speaking another MCP protocol era or version than the one
   * recorded (KOBE-1012, Chris D-2): recorded only, never held for re-approval. `toolsChanged`:
   * the same probe also found tool or template drift, which the usual drift rules handle.
   * System actor (the refresh: periodic, a Re-probe, or a re-probe a call asked for).
   */
  "mcp.connector.protocol_changed": event("site", {
    connectorId: id,
    name: z.string().max(64),
    era: z.enum(PROTOCOL_ERAS),
    version: z.string().regex(PROTOCOL_VERSION_PATTERN),
    previousEra: z.enum(PROTOCOL_ERAS),
    previousVersion: z.string().regex(PROTOCOL_VERSION_PATTERN),
    toolsChanged: z.boolean(),
  }),
  /**
   * The periodic refresh started skipping a connector because it asked for credentials and no
   * usable site key or admin key exists (KOBE-431); site admins are told. System actor; written
   * when the skip begins, not on every pass.
   */
  "mcp.connector.refresh_skipped": event("site", {
    connectorId: id,
    name: z.string().max(64),
    reason: z.enum(["auth_required"]),
  }),
  /**
   * A site admin re-probed a connector now (KOBE-430, the Re-probe button): the periodic
   * refresh's probe and drift for one connector, or the pin path for one without pins. Counts,
   * the outcome and the credential's kind only: never tool names, the URL or a key.
   */
  "mcp.connector.refreshed": event("site", {
    connectorId: id,
    name: z.string().max(64),
    outcome: z.enum(["unchanged", "drifted", "pinned", "failed"]),
    reason: z
      .string()
      .regex(/^[a-z_]{1,32}$/)
      .optional(),
    changed: z.number().int().nonnegative(),
    added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
    credential: z.enum(["site_key", "admin_key", "admin_oauth", "none"]).optional(),
    adminId: id.optional(),
  }),
  /**
   * The refresh began not checking a connector's MCP Apps templates while its tools were checked
   * (KOBE-433 re-review NEW-2): `resources/list` failed, an outdated proxy, a failed write. Site
   * admins are told; only approved bytes are ever served meanwhile.
   */
  "mcp.connector.templates_skipped": event("site", {
    connectorId: id,
    name: z.string().max(64),
    reason: z.string().regex(/^[a-z_]{1,32}$/),
  }),
  /**
   * The refresh stored a connector's first skill listing (KOBE-1017, Skills over MCP): how many
   * skills wait for review and how many Kaiju declined; `truncated` when the listing was cut at
   * the MS-7 caps. Counts only. System actor.
   */
  "mcp.connector.skills_pinned": event("site", {
    connectorId: id,
    name: z.string().max(64),
    skills: z.number().int().nonnegative(),
    declined: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }),
  /**
   * The refresh began not listing a connector's skills while its tools were checked (KOBE-1017,
   * spec mcp-skills §5.5: an auth wall, an RPC error, an outdated proxy, a failed write); the
   * stored skills stay as they were. Written when the skip begins or its reason changes.
   */
  "mcp.connector.skills_skipped": event("site", {
    connectorId: id,
    name: z.string().max(64),
    reason: z.string().regex(/^[a-z_]{1,32}$/),
  }),
  /**
   * A connector sync job finished across every Workspace (KOBE-1019, MS-D; system actor): counts
   * only, left out when a Workspace count among them is 1 or 2 (SK26), as for the Default sync.
   */
  "mcp.connector.skills_synced": event("site", {
    connectorId: id,
    reason: z.enum(["approved", "refreshed", "connector_removed", "connector_changed"]),
    teams: count,
    masked: z.boolean(),
    added: count.optional(),
    removed: count.optional(),
    optedOut: count.optional(),
    nameConflicts: count.optional(),
  }),
  /** A connector sync job failed on every retry and was parked; the queue moved on (KOBE-1019). */
  "mcp.connector.skills_sync_failed": event("site", {
    connectorId: id,
    reason: z.enum(["approved", "refreshed", "connector_removed", "connector_changed"]),
    attempts: count,
    error: z.string().regex(/^[a-z0-9_]{1,64}$/),
  }),
  /**
   * Kaiju declined a skill a connector lists, before any fetch (KOBE-1017, MS-7): generated
   * content (`dynamic`), over the extension's limits, or malformed. The skill's URI and name.
   */
  "mcp.connector.skill_declined": event("site", {
    connectorId: id,
    name: z.string().max(64),
    skillUri: skillUri,
    skillName: skillName.optional(),
    reason: z.enum(CONNECTOR_SKILL_DECLINE_REASONS),
  }),
  /**
   * A Site admin opened a connector skill's review and Kaiju fetched its files once through
   * mcp-proxy (KOBE-1018, MS-4): the manifest, how many files and bytes, and the scan's verdict
   * (`unscanned` when the scan did not finish). Never the content.
   */
  "mcp.connector.skill_fetched": event("site", {
    connectorId: id,
    name: z.string().max(64),
    skillUri: skillUri,
    skillName: skillName,
    manifestHash,
    files: count,
    bytes: count,
    verdict: z.enum(["pass", "caution", "block", "unscanned"]),
  }),
  /**
   * A Site admin approved a connector skill's manifest (KOBE-1018, MS-C §6): the Catalog version
   * it became (`first`: the Catalog skill was made now), its Kaiju name and number, the scan
   * verdict, a Block override, and how many Caution findings were acknowledged.
   */
  "mcp.connector.skill_approved": event("site", {
    connectorId: id,
    name: z.string().max(64),
    skillUri: skillUri,
    skillName: skillName,
    manifestHash,
    skillId: id,
    registryVersionId: id,
    kaijuName: catalogName,
    semver: z.string().max(32),
    verdict: skillVerdict,
    scanOverride: z.literal(true).optional(),
    acknowledgedFindings: count,
    first: z.boolean(),
  }),
  /**
   * A Site admin rejected a connector skill's manifest (KOBE-1018, MS-C §6): the same manifest is
   * not offered again, a later change is. `approvedKept`: a change of an approved skill, whose
   * approved version keeps serving.
   */
  "mcp.connector.skill_rejected": event("site", {
    connectorId: id,
    name: z.string().max(64),
    skillUri: skillUri,
    skillName: skillName,
    manifestHash,
    approvedKept: z.boolean(),
  }),
  /** A site admin set or replaced a connector's site-wide API key (KOBE-303); never the key or its hint. */
  "mcp.connector.site_key_set": event("site", {
    connectorId: id,
    name: z.string().max(64),
    replaced: z.boolean(),
  }),
  /**
   * A connector's site-wide API key was removed (KOBE-303): by an admin, by a change of URL or
   * mode, or with the connector itself (KOBE-454).
   */
  "mcp.connector.site_key_removed": event("site", {
    connectorId: id,
    name: z.string().max(64),
    reason: z.enum(["removed", "url_changed", "mode_changed", "connector_removed"]),
  }),
  // ── connector prompts as slash commands (KOBE-988, MCP-6): names and hashes, never prompt text ──
  /**
   * The refresh stored a connector's first prompt listing (KOBE-988); every prompt waits for a
   * Site admin's review. Counts only.
   */
  "mcp.connector.prompts_pinned": event("site", {
    connectorId: id,
    name: z.string().max(64),
    listed: z.number().int().nonnegative(),
    invalid: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }),
  /**
   * The refresh found a connector's prompts changed (KOBE-988): changed approved ones are held
   * (offered nowhere) until a Site admin approves them again, new ones wait for review, removed
   * ones are no longer offered. Prompt names only.
   */
  "mcp.connector.prompts_drift": event("site", {
    connectorId: id,
    name: z.string().max(64),
    changed: promptNames,
    added: promptNames,
    removed: promptNames,
  }),
  /**
   * The refresh began not listing a connector's prompts while its tools were checked (KOBE-988);
   * the stored prompts stay as they were. Written when the skip begins or its reason changes.
   */
  "mcp.connector.prompts_skipped": event("site", {
    connectorId: id,
    name: z.string().max(64),
    reason: z.string().regex(/^[a-z_]{1,32}$/),
  }),
  /** A Site admin approved or rejected one prompt definition (KOBE-988), with its hash. */
  "mcp.connector.prompt_reviewed": event("site", {
    connectorId: id,
    name: z.string().max(64),
    command: promptName,
    decision: z.enum(["approved", "rejected"]),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  /** A Workspace admin changed which approved prompts of a connector its members may use. */
  "mcp.connector.prompts_team_changed": event("team", {
    connectorId: id,
    name: z.string().max(64),
    commands: promptNames,
  }),
  /**
   * A member expanded a connector prompt into their composer (KOBE-988): which prompt and how many
   * arguments; never the argument values or the text.
   */
  "mcp.connector.prompt_used": event("team", {
    connectorId: id,
    name: z.string().max(64),
    command: promptName,
    arguments: z.number().int().nonnegative(),
  }),
  // ── connector resources for agents (KOBE-1119, RS-1): switches, template pins; never URIs read ──
  /** A Site admin turned "Let agents read this connector's resources" on or off (CR-1). */
  "mcp.connector.resources_set": event("site", {
    connectorId: id,
    name: z.string().max(64),
    enabled: z.boolean(),
  }),
  /** A Workspace admin turned the connector's resources off or on again for the Workspace (CR-3). */
  "mcp.connector.resources_team_changed": event("team", {
    connectorId: id,
    name: z.string().max(64),
    enabled: z.boolean(),
  }),
  /** The refresh stored a connector's first resource template listing; every one waits (CR-2). */
  "mcp.connector.resource_templates_pinned": event("site", {
    connectorId: id,
    name: z.string().max(64),
    listed: z.number().int().nonnegative(),
    invalid: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }),
  /**
   * The refresh found a connector's resource templates changed: changed approved ones are disabled
   * until a Site admin approves them again, new ones wait, removed ones are gone. Counts only (a
   * URI template can name a customer's host or path).
   */
  "mcp.connector.resource_templates_drift": event("site", {
    connectorId: id,
    name: z.string().max(64),
    changed: z.number().int().nonnegative(),
    added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
  }),
  /** The refresh began not listing a connector's resource templates; the stored ones stay. */
  "mcp.connector.resource_templates_skipped": event("site", {
    connectorId: id,
    name: z.string().max(64),
    reason: z.string().regex(/^[a-z_]{1,32}$/),
  }),
  /** A Site admin approved or disabled one resource template definition, with its hash. */
  "mcp.connector.resource_template_reviewed": event("site", {
    connectorId: id,
    name: z.string().max(64),
    templateId: id,
    decision: z.enum(["approved", "disabled"]),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
  }),
} as const satisfies Record<string, AuditEventDef>;

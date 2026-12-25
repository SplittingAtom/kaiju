import type { AuditEventDoc } from "./fragments.js";
import type { CONNECTORS_EVENTS } from "./connectors.js";

/**
 * The docs/audit-log.md rows of the connectors area's events (KOBE-815), in name order; the table is
 * generated from these (`pnpm --filter @kaiju/db audit:doc`). Add an event's row here in name order.
 */
export const CONNECTORS_EVENT_DOCS = {
  "mcp.connector.drift": {
    fields:
      "`connectorId`, `name`, `changed`, `added`, `removed` (tool names only), `templates` (`changed`, `added`, `removed` URIs; `invalid` URI and reason, KOBE-433), `skills?` (`changed`, `added`, `removed` skill names, KOBE-1017)",
    when: "The periodic refresh found live tools differing from the pins (KOBE-102): changed and new tools are disabled until re-approved, removed ones are no longer offered. Connector skills (KOBE-1017): changed ones keep their approved version until re-approved, new ones wait for review, removed ones were confirmed gone with `skills/get`. System actor",
  },
  "mcp.connector.drift_notified": {
    fields:
      "`connectorId`, `driftSeq`, `recipientId`, `emailed`, `kind?` (drift, skipped; KOBE-431)",
    when: "A recipient was handled for one drift event (KOBE-103); `emailed` is false when the per-connector, per-recipient rate limit suppressed the email. Dedupe and rate-limit record. System actor",
  },
  "mcp.connector.elicitation_set": {
    fields: "`connectorId`, `name`, `enabled`",
    when: 'A site admin turned a connector\'s "Let this connector ask members for input" switch on or off (KOBE-986); recorded only on a change',
  },
  "mcp.connector.link_origins_set": {
    fields: "`connectorId`, `name`, `origins`",
    when: "A site admin set the origins a connector's MCP Apps may open in a new tab without the member confirming (KOBE-656); recorded only on a change",
  },
  "mcp.connector.pinned": {
    fields:
      "`connectorId`, `name`, `tools`, `hash`, `templates` (ui:// URI and SHA-256, KOBE-433), `excluded?` (name and reason of each tool left out, at most 100; KOBE-1013)",
    when: "Kaiju probed a connector's `tools/list` and pinned every tool (SHA-256 over name, description, input schema and annotations; KOBE-101, KOBE-936), except tools with invalid `x-mcp-header` declarations, which are left out (KOBE-1013)",
  },
  "mcp.connector.probe_credential": {
    fields:
      "`connectorId`, `name`, `purpose` (pin, refresh), `credential` (site_key, admin_key, admin_oauth, none), `adminId?`",
    when: "Which credential probed a connector's `tools/list` (KOBE-431): its site-wide key, the own key of site admin `adminId`, that admin's own OAuth access token (`admin_oauth`, KOBE-784), or none; never a member's key, never the value. Every pin by an admin; the periodic refresh only when its choice changes",
  },
  "mcp.connector.prompt_reviewed": {
    fields:
      "`connectorId`, `name`, `command` (the prompt's name), `decision` (approved, rejected), `hash` (SHA-256 of the definition)",
    when: "A Site admin approved or rejected one connector prompt definition in the connector review (KOBE-988); only approved prompts can be enabled by Workspace admins",
  },
  "mcp.connector.prompt_used": {
    fields: "`connectorId`, `name`, `command` (the prompt's name), `arguments` (count)",
    when: "A member expanded a connector prompt into their composer with a slash command (KOBE-988); never the argument values or the prompt text",
  },
  "mcp.connector.prompts_drift": {
    fields: "`connectorId`, `name`, `changed`, `added`, `removed` (prompt names)",
    when: "The refresh found a connector's prompts changed (KOBE-988): changed approved prompts are offered nowhere until a Site admin approves them again, new ones wait for review, removed ones are gone. System actor",
  },
  "mcp.connector.prompts_pinned": {
    fields: "`connectorId`, `name`, `listed`, `invalid` (counts), `truncated`",
    when: "The refresh stored a connector's first prompt listing (KOBE-988); every prompt waits for a Site admin's review. Counts only. System actor",
  },
  "mcp.connector.prompts_skipped": {
    fields: "`connectorId`, `name`, `reason`",
    when: "The refresh began not listing a connector's prompts while its tools were checked (KOBE-988): an auth wall, an RPC error, an outdated proxy, a failed write; the stored prompts stay as they were. System actor",
  },
  "mcp.connector.prompts_team_changed": {
    fields: "`connectorId`, `name`, `commands` (names of the prompts now enabled)",
    when: "A Workspace admin changed which Site-approved prompts of a connector its members may use as slash commands (KOBE-988)",
  },
  "mcp.connector.protocol_changed": {
    fields:
      "`connectorId`, `name`, `era`, `version`, `previousEra`, `previousVersion` (era modern or legacy; version a date), `toolsChanged`",
    when: "A probe found a connector's server speaking another MCP protocol era or version than recorded (KOBE-1012): recorded only, no re-approval; tool changes found by the same probe follow the drift rules. System actor",
  },
  "mcp.connector.reapproved": {
    fields: "`connectorId`, `name`, `tools`, `templates` (URI and SHA-256, KOBE-434)",
    when: "A site admin re-approved drifted tools (KOBE-102)",
  },
  "mcp.connector.refresh_skipped": {
    fields: "`connectorId`, `name`, `reason` (auth_required)",
    when: "The periodic refresh began skipping a connector that asks for credentials with no usable site key or admin key (KOBE-431); site admins are emailed and see it on the connector page. System actor",
  },
  "mcp.connector.refreshed": {
    fields:
      "`connectorId`, `name`, `outcome` (unchanged, drifted, pinned, failed), `reason?` (failure code), `changed`, `added`, `removed` (counts), `credential?` (site_key, admin_key, admin_oauth, none), `adminId?`",
    when: "A site admin re-probed a connector now with the Re-probe button (KOBE-430): the periodic refresh's probe and drift for one connector, or the pin path when it had no pins. Counts only; never tool names, the URL or a key",
  },
  "mcp.connector.registered": {
    fields: "`connectorId`, `name`, `authKind`",
    when: "A site admin registered an MCP server (KOBE-100); the URL is not recorded",
  },
  "mcp.connector.removed": {
    fields: "`connectorId`, `name`, `soft`, `teams`, `siteKeyDropped`, `grants`, `skillsArchived?`",
    when: "A connector was removed; `soft` when teams still used it so it stays disabled (KOBE-100); its site key and member grants are destroyed with it (KOBE-454); its Catalog skills are archived and leave every Workspace (KOBE-1019)",
  },
  "mcp.connector.resource_template_reviewed": {
    fields:
      "`connectorId`, `name`, `templateId`, `decision` (approved, disabled), `hash` (SHA-256 of the definition)",
    when: "A Site admin approved or disabled one connector resource template definition (KOBE-1119, CR-2); only approved templates are offered to agents",
  },
  "mcp.connector.resource_templates_drift": {
    fields: "`connectorId`, `name`, `changed`, `added`, `removed` (counts)",
    when: "The refresh found a connector's resource templates changed (KOBE-1119): changed approved templates are disabled until a Site admin approves them again, new ones wait for review, removed ones are gone. System actor",
  },
  "mcp.connector.resource_templates_pinned": {
    fields: "`connectorId`, `name`, `listed`, `invalid` (counts), `truncated`",
    when: "The refresh stored a connector's first resource template listing (KOBE-1119); every template waits for a Site admin's review. Counts only. System actor",
  },
  "mcp.connector.resource_templates_skipped": {
    fields: "`connectorId`, `name`, `reason`",
    when: "The refresh began not listing a connector's resource templates (KOBE-1119): an auth wall, an RPC error, an outdated proxy, a failed write; the stored templates stay as they were. System actor",
  },
  "mcp.connector.resources_set": {
    fields: "`connectorId`, `name`, `enabled`",
    when: "A Site admin turned a connector's \"Let agents read this connector's resources\" switch on or off (KOBE-1119, CR-1; off by default); recorded only on a change",
  },
  "mcp.connector.resources_team_changed": {
    fields: "`connectorId`, `name`, `enabled`",
    when: "A Workspace admin turned a connector's resources off, or on again, for the Workspace (KOBE-1119, CR-3; on by default); recorded only on a change",
  },
  "mcp.connector.site_key_removed": {
    fields:
      "`connectorId`, `name`, `reason` (removed, url_changed, mode_changed, connector_removed)",
    when: "A connector's site-wide API key was removed by an admin, or dropped because its URL or credential mode changed (KOBE-303) or the connector was removed (KOBE-454)",
  },
  "mcp.connector.site_key_set": {
    fields: "`connectorId`, `name`, `replaced`",
    when: "A site admin set or replaced a connector's site-wide API key (KOBE-303); never the key or its hint",
  },
  "mcp.connector.skill_approved": {
    fields:
      "`connectorId`, `name`, `skillUri`, `skillName`, `manifestHash`, `skillId`, `registryVersionId`, `kaijuName`, `semver`, `verdict`, `scanOverride?`, `acknowledgedFindings`, `first`",
    when: "A Site admin approved a connector skill's manifest in the connector's review (KOBE-1018, Skills over MCP): it became a Catalog version (`first`: the Catalog skill was made now) with publisher `connector`",
  },
  "mcp.connector.skill_declined": {
    fields:
      "`connectorId`, `name`, `skillUri`, `skillName?`, `reason` (invalid, name_mismatch, frontmatter_too_large, dynamic, too_many_files, too_large, skill_md_too_large)",
    when: "Kaiju declined a skill a connector lists before fetching anything (KOBE-1017, MS-7): generated content, over the extension's limits, or malformed. System actor",
  },
  "mcp.connector.skill_fetched": {
    fields:
      "`connectorId`, `name`, `skillUri`, `skillName`, `manifestHash`, `files`, `bytes`, `verdict` (pass, caution, block, unscanned)",
    when: "A Site admin opened a connector skill's review: Kaiju fetched and verified its files once through mcp-proxy with the connector's admin credential and scanned them (KOBE-1018, MS-4). Never the content",
  },
  "mcp.connector.skill_rejected": {
    fields: "`connectorId`, `name`, `skillUri`, `skillName`, `manifestHash`, `approvedKept`",
    when: "A Site admin rejected a connector skill's manifest (KOBE-1018): the same manifest is not offered again, a later change is; an approved skill keeps serving its approved version",
  },
  "mcp.connector.skills_pinned": {
    fields: "`connectorId`, `name`, `skills`, `declined` (counts), `truncated`",
    when: "The refresh stored a connector's first skill listing (KOBE-1017, Skills over MCP); the skills wait for a Site admin's review. Counts only. System actor",
  },
  "mcp.connector.skills_skipped": {
    fields: "`connectorId`, `name`, `reason`",
    when: "The refresh began not listing a connector's skills while its tools were checked (KOBE-1017): an auth wall, an RPC error, an outdated proxy, a failed write; the stored skills stay as they were. System actor",
  },
  "mcp.connector.skills_sync_failed": {
    fields: "`connectorId`, `reason`, `attempts`, `error` (code)",
    when: "A connector sync job failed on every retry and was parked as failed; the queue moved on (KOBE-1019). System actor",
  },
  "mcp.connector.skills_synced": {
    fields:
      "`connectorId`, `reason` (approved, refreshed, connector_removed, connector_changed), `teams`, `masked`, `added?`, `removed?`, `optedOut?`, `nameConflicts?`",
    when: "A connector sync job finished across every Workspace: installs of the connector's skills follow the connector (KOBE-1019, Skills over MCP). System actor; counts left out when one is 1 or 2 (SK26)",
  },
  "mcp.connector.team_changed": {
    fields:
      "`connectorId`, `name`, `change` (enabled, exposure_changed, disabled, member_site_credentials), `exposure?` (read_only, all, custom), `tools?` (the custom tick list, Pi tool names), `memberSiteCredentials?`",
    when: 'A team admin enabled a connector for the team, changed its exposure or tick list, disabled it (KOBE-104), or turned "Members may use their Site credential" on or off (KOBE-934, `memberSiteCredentials`); no event when nothing changed; never URLs or credentials',
  },
  "mcp.connector.template_placement_set": {
    fields: "`connectorId`, `name`, `uri`, `previous`, `placement`",
    when: "A site admin set where a pinned MCP Apps template opens (`chat`, `artifacts` or `rail`, KOBE-531); recorded only on a change",
  },
  "mcp.connector.templates_skipped": {
    fields: "`connectorId`, `name`, `reason`",
    when: "The refresh began not checking a connector's MCP Apps templates while its tools were checked (KOBE-433): resources/list failed, an outdated proxy, a failed write. Site admins are emailed and see it on the connector page. System actor",
  },
  "mcp.connector.tool_exposure_set": {
    fields: "`connectorId`, `name`, `previous`, `toolExposure` (auto, direct, deferred)",
    when: "A site admin set how a connector's tools reach the model (KOBE-1067): Automatic (deferred above 15 tools), Direct or Deferred (found through `tool_search`); recorded only on a change",
  },
  "mcp.connector.updated": {
    fields:
      "`connectorId`, `name`, `changed` (name, url, iconUrl, authKind, status, credentialSource), `previousName?`",
    when: "A connector was edited; `changed` lists field names only (KOBE-100). The upgrade to Kaiju's built-in connector names renamed a registered `kaiju` or `kaiju-git` to `<name>-registered` with the system as actor and the old name in `previousName` (KOBE-826)",
  },
} satisfies Record<keyof typeof CONNECTORS_EVENTS, AuditEventDoc>;

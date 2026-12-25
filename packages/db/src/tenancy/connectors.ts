import { ALL_PRIVILEGES, defineDomain } from "./types.js";

/** MCP Connectors (KOBE-58–62); the built-in web search (KOBE-63) was removed by KOBE-606. */
export const connectors = defineDomain({
  // Team enablement and exposure of a connector (KOBE-58 minimal model; KOBE-60 manages it), and
  // each user's own API-key grant for it (KOBE-108; sealed with the KOBE-107 envelope).
  // A conversation's connectors turned off by its owner (KOBE-451). A team admin's grant letting one
  // MCP App call one write tool (KOBE-642).
  // A connector's requests for a member's input during a call (KOBE-986): they follow their run.
  // Connector tasks parked for a conversation (KOBE-987, MCP Tasks extension).
  team: [
    "team_connectors",
    "connector_grants",
    "thread_connectors_off",
    "app_tool_grants",
    "mcp_elicitations",
    "connector_tasks",
  ],
  // A member's own credential for a connector, set once for the whole Site and used in every
  // Workspace that enables it (KOBE-934; sealed like connector_grants, bound to user + connector).
  user: ["member_connector_credentials"],
  siteWide: [
    "connectors",
    "connector_site_keys",
    "connector_ui_resources",
    "connector_skills",
    "connector_prompts",
    "connector_resource_templates",
    "connector_skill_reviews",
    "connector_skill_syncs",
    "connector_skill_optout_summary",
  ],
  grants: {
    // The connector registry (site admins, KOBE-59): server URL, auth kind, pinned tools; no
    // team data. Deleting a connector cascades into every team's `team_connectors` row for it
    // (intended). The registry API (KOBE-100) soft-deletes a connector teams still use instead.
    connectors: ALL_PRIVILEGES,
    // A connector's site-wide API key (KOBE-303), sealed like connector_grants: no team data.
    connector_site_keys: ALL_PRIVILEGES,
    // A connector's pinned MCP Apps `ui://` templates (KOBE-433): no team data; they cascade with
    // the connector.
    connector_ui_resources: ALL_PRIVILEGES,
    // The skills a connector lists (KOBE-1017, Skills over MCP MS-B): URIs, frontmatter and file
    // digests as listed, the review state; no team data, no file bytes, no per-member content
    // (MS-8). They cascade with the connector.
    connector_skills: ALL_PRIVILEGES,
    // The prompts a connector lists (KOBE-988, MCP prompts as slash commands): definitions as
    // listed and their review state; no team data, no prompt text. They cascade with the connector.
    connector_prompts: ALL_PRIVILEGES,
    // The resource templates a connector lists (KOBE-1119, RS-1): definitions as listed and their
    // pin state; no team data, no resource content, no URIs a member read. Cascade with the connector.
    connector_resource_templates: ALL_PRIVILEGES,
    // A Site admin's review of one connector skill manifest (KOBE-1018, MS-C): file paths,
    // digests and sizes as fetched and the scan; the bytes live in the object store by digest.
    // No team data; they cascade with the skill.
    connector_skill_reviews: ALL_PRIVILEGES,
    // Connector sync jobs (KOBE-1019, MS-D): connector id, cursor and counts; no team data (the
    // cursor is a team id used only as a position). Kept as the record.
    connector_skill_syncs: ["SELECT", "INSERT", "UPDATE"],
    // Which Workspaces turned off each connector skill (KOBE-1027): team id and Workspace name
    // only, refreshed by the sync and each opt-out change, so rows are replaced and deleted.
    connector_skill_optout_summary: ALL_PRIVILEGES,
  },
  teamReferencing: {
    connector_skill_optout_summary:
      "(KOBE-1020/1027, user-approved 2026-12-20; CLAUDE.md) Which Workspaces turned off each " +
      "connector skill: team id and Workspace name only (no reason, no member, no other team " +
      "data), copied from team_skill_optouts by the connector skill sync inside each " +
      "Workspace's withTeam() and by Turn off / Turn on again; read only by Site admins on the " +
      "skill's Catalog page. ON DELETE CASCADE with the team; the deletion's settlement drops " +
      "the rows first. Only skill-sync/optout-summary.ts names it (guard test).",
  },
});

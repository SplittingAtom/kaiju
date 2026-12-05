import type { CatalogArea } from "./build.js";
import { teamAttentionDetails } from "./details/admin-attention.js";
import { teamSummaryDetails } from "./details/admin-summary.js";
import { teamDetails } from "./details/team.js";
import { teamAdminDetails } from "./details/team-admin.js";
import { teamGitDetails } from "./details/team-git.js";
import { teamWorkspaceRebuildDetails } from "./details/workspace-rebuild.js";

/**
 * OpenAPI catalog: the active team's administration and shared views (KOBE-727; routes in
 * `routes/team*.ts`, `budgets.ts`, `usage.ts`).
 */
export const teamAreas: readonly CatalogArea[] = [
  {
    tag: "Team",
    detailed: true,
    teamScoped: true,
    details: {
      ...teamDetails,
      ...teamAdminDetails,
      ...teamGitDetails,
      ...teamWorkspaceRebuildDetails,
      ...teamAttentionDetails,
      ...teamSummaryDetails,
    },
    description:
      "The active team: members, invitations, policy, connectors, egress, budgets, retention, audit " +
      "and settings. Team-scoped: send X-Kaiju-Team; changes need the named team permission.",
    entries: [
      ["get", "/v1/team", "Get the active team, the caller's role and permissions"],
      [
        "get",
        "/v1/team/attention",
        "Count what needs a Workspace admin's attention",
        "Team admins and Workspace memory stewards: only the queues their role may act on (KOBE-850).",
      ],
      [
        "get",
        "/v1/team/summary",
        "Summarise the Workspace's runs, failures, usage, approvals and provider errors",
        "Team admins: only the tiles their role may open (KOBE-852). Last 24 h and 7 d; " +
          "rate limited per user (20 a minute), cached for 60 s.",
      ],
      ["get", "/v1/team/apps", "List the member's live MCP Apps", "Team members (`team.chat`)."],
      [
        "post",
        "/v1/team/apps/{appId}/calls",
        "Call a tool of an MCP App's connector",
        "Team members (`team.chat`). Decided and audited by the server; body is capped at 64 KiB.",
      ],
      [
        "get",
        "/v1/team/apps/{appId}/frame",
        "Serve the sandboxed HTML document of an approved MCP App",
        "HTML frame; only pinned and approved bytes, for the team named in the query.",
      ],
      [
        "get",
        "/v1/team/apps/{appId}/template",
        "Get an MCP App's approved template as JSON",
        "Team members (`team.chat`). JSON only, never `text/html`.",
      ],
      [
        "get",
        "/v1/team/apps/{appId}/tools",
        "List the tools an MCP App's bridge may call",
        "Team members (`team.chat`). Rate limited like calls.",
      ],
      ["get", "/v1/team/audit", "List the team's audit events", "Team admins (`team.audit.read`)."],
      [
        "get",
        "/v1/team/audit/export",
        "Download the team's audit events for a date range",
        "Team admins (`team.audit.read`). CSV or JSONL download.",
      ],
      [
        "get",
        "/v1/team/break-glass",
        "List site admin break-glass grants on the team",
        "Team admins (`team.audit.read`). A legal hold hides the reason and subject.",
      ],
      [
        "get",
        "/v1/team/budgets",
        "Get the team's budgets and per-member budgets",
        "Team admins (`team.budgets.manage`).",
      ],
      [
        "put",
        "/v1/team/budgets/eval-cap",
        "Set or clear the team's eval spend cap",
        "Team admins (`team.budgets.manage`).",
      ],
      [
        "delete",
        "/v1/team/budgets/members/{userId}",
        "Remove a member's own budget",
        "Team admins (`team.budgets.manage`). 409 `changed_since_approval` when `expected` differs.",
      ],
      [
        "put",
        "/v1/team/budgets/members/{userId}",
        "Set a member's own budget",
        "Team admins (`team.budgets.manage`).",
      ],
      [
        "get",
        "/v1/team/budgets/status",
        "Get the caller's budget status (drives the chat banner)",
        "Team members (`team.read`).",
      ],
      [
        "put",
        "/v1/team/budgets/team",
        "Set the team's budget and per-user request rate",
        "Team admins (`team.budgets.manage`).",
      ],
      [
        "get",
        "/v1/team/connectors",
        "List registered connectors and what the team enabled",
        "Team members (`team.read`).",
      ],
      [
        "delete",
        "/v1/team/connectors/{id}",
        "Disable a connector for the team",
        "Team admins (`team.connectors.manage`). 409 `changed_since_approval` when `expectedExposure` differs.",
      ],
      [
        "put",
        "/v1/team/connectors/{id}",
        "Enable a connector for the team with an exposure level",
        "Team admins (`team.connectors.manage`).",
      ],
      [
        "get",
        "/v1/team/connectors/kaiju",
        "Get the built-in Kaiju connector's site switch and team level",
        "Team members (`team.read`).",
      ],
      [
        "put",
        "/v1/team/connectors/kaiju",
        "Set the team's level for the built-in Kaiju connector",
        "Team admins (`team.connectors.manage`).",
      ],
      [
        "get",
        "/v1/team/egress",
        "Show the domains the team's sandboxes may reach",
        "Team members (`team.read`); header names only for team admins.",
      ],
      [
        "delete",
        "/v1/team/egress/domains/{domain}",
        "Disable an egress domain for the team",
        "Team admins (`team.egress.manage`).",
      ],
      [
        "put",
        "/v1/team/egress/domains/{domain}",
        "Enable an egress domain within the site ceiling",
        "Team admins (`team.egress.manage`).",
      ],
      [
        "delete",
        "/v1/team/egress/domains/{domain}/headers",
        "Remove a domain's injected headers",
        "Team admins (`team.egress.manage`).",
      ],
      [
        "put",
        "/v1/team/egress/domains/{domain}/headers",
        "Replace a domain's injected headers (values are write-only)",
        "Team admins (`team.egress.manage`). Refused on wildcard domains.",
      ],
      [
        "get",
        "/v1/team/egress/requests",
        "List members' egress access requests",
        "Team admins (`team.egress.manage`).",
      ],
      [
        "post",
        "/v1/team/egress/requests/{id}",
        "Decide an egress access request",
        "Team admins (`team.egress.manage`); team-scope requests only unless also a site admin.",
      ],
      [
        "get",
        "/v1/team/git/connections",
        "List the Workspace's git connections",
        "Team members (`team.read`); credential details, capabilities and health only for Workspace admins.",
      ],
      [
        "post",
        "/v1/team/git/connections",
        "Connect a git organization (tested before it is stored)",
        "Workspace admins (`team.git.manage`). At most 5 per Workspace, one per host and organization; rate limited.",
      ],
      [
        "post",
        "/v1/team/git/connections/test",
        "Test a git credential without saving",
        "Workspace admins (`team.git.manage`). Rate limited.",
      ],
      [
        "delete",
        "/v1/team/git/connections/{id}",
        "Disconnect a git organization",
        "Workspace admins (`team.git.manage`). Deletes the credential; repositories on the host stay.",
      ],
      [
        "get",
        "/v1/team/git/connections/{id}",
        "Get one git connection",
        "Team members (`team.read`); the admin view for Workspace admins.",
      ],
      [
        "patch",
        "/v1/team/git/connections/{id}",
        "Change a git connection's settings",
        "Workspace admins (`team.git.manage`). Access level, repository defaults, push limit, direct commits, agents, display name.",
      ],
      [
        "post",
        "/v1/team/git/connections/{id}/check",
        "Check a git connection's health now",
        "Workspace admins (`team.git.manage`). Rate limited.",
      ],
      [
        "get",
        "/v1/team/git/settings",
        "Get the Workspace's git settings",
        "Workspace admins (`team.git.manage`). The commit author email of sandbox commits.",
      ],
      [
        "patch",
        "/v1/team/git/settings",
        "Change the Workspace's git settings",
        "Workspace admins (`team.git.manage`). Audited with the old and new value; not available to agents.",
      ],
      [
        "put",
        "/v1/team/git/connections/{id}/credential",
        "Replace a git connection's credential (write-only)",
        "Workspace admins (`team.git.manage`). Tested before it replaces the old one; rate limited.",
      ],
      [
        "get",
        "/v1/team/eval-settings",
        "Get the team's pre-publish eval gate settings",
        "Team members (`team.read`).",
      ],
      [
        "put",
        "/v1/team/eval-settings",
        "Change the team's pre-publish eval gate settings",
        "Team admins (`team.eval.manage`). Audited.",
      ],
      [
        "get",
        "/v1/team/invites",
        "List the team's pending invitations",
        "Team admins (`team.members.manage`).",
      ],
      [
        "post",
        "/v1/team/invites",
        "Invite someone to the team by email",
        "Team admins (`team.members.manage`). The invitee must accept.",
      ],
      [
        "delete",
        "/v1/team/invites/{id}",
        "Revoke a pending team invitation",
        "Team admins (`team.members.manage`).",
      ],
      [
        "get",
        "/v1/team/members",
        "List the team's members and roles",
        "Team members (`team.members.read`).",
      ],
      [
        "delete",
        "/v1/team/members/{userId}",
        "Remove a member from the team",
        "Team admins (`team.members.manage`). `expectedRole` guards against a changed role.",
      ],
      [
        "patch",
        "/v1/team/members/{userId}",
        "Change a member's team role",
        "Team admins (`team.members.manage`).",
      ],
      [
        "post",
        "/v1/team/members/{userId}/take-over",
        "Make an identity-provider-managed membership the team's own",
        "Team admins (`team.members.manage`). Audited as `identity.member.taken_over`.",
      ],
      [
        "get",
        "/v1/team/sessions",
        "List the Workspace's awake sandboxes and active runs with CPU and memory",
        "Team admins (`team.members.manage`). KOBE-851: member and agent names, never thread " +
          "titles; rate limited per user (20 a minute), metrics cached for 15 s. Usage is null " +
          "with a `metrics.reason` when the cluster's metrics API is not available.",
      ],
      [
        "get",
        "/v1/team/offboarded",
        "List departed members whose workspaces can still be exported",
        "Team admins (`team.members.manage`).",
      ],
      [
        "get",
        "/v1/team/offboarded/{userId}/export",
        "Download a departed member's workspace as a zip",
        "Team admins (`team.members.manage`). File download; every download is audited.",
      ],
      [
        "get",
        "/v1/team/workspaces/{userId}/rebuild",
        "Whether a member's workspace volume is lost, and when it last synced",
        "Team admins (`team.members.manage`). KOBE-739; same answer as `GET /v1/workspace/rebuild`.",
      ],
      [
        "post",
        "/v1/team/workspaces/{userId}/rebuild",
        "Rebuild a member's lost workspace from the last sync",
        "Team admins (`team.members.manage`). Body `{confirm: true}`; as `POST /v1/workspace/rebuild`, audited with the admin as actor (`byAdmin`).",
      ],
      [
        "get",
        "/v1/team/policy/member-rules",
        "List every member's remembered approval rules",
        "Team admins (`team.policy.manage`).",
      ],
      [
        "delete",
        "/v1/team/policy/member-rules/{id}",
        "Revoke a member's remembered approval rule",
        "Team admins (`team.policy.manage`).",
      ],
      [
        "get",
        "/v1/team/policy/my-rules",
        "List the caller's own remembered approval rules",
        "Team members (`team.read`).",
      ],
      [
        "delete",
        "/v1/team/policy/my-rules/{id}",
        "Revoke one of the caller's remembered approval rules",
        "Team members (`team.read`).",
      ],
      [
        "get",
        "/v1/team/policy/agent-variable-values",
        "Whether editor_read shows the agent variable values in this team",
        "Team members (`team.read`).",
      ],
      [
        "put",
        "/v1/team/policy/agent-variable-values",
        "Turn variable values for the agent on or off, or follow the Site default",
        "Team admins (`team.policy.manage`).",
      ],
      [
        "get",
        "/v1/team/policy/remember-limits",
        "Get the limits on remembered approvals",
        "Team members (`team.read`).",
      ],
      [
        "put",
        "/v1/team/policy/remember-limits",
        "Set the team's remembered-approval limits (can only tighten the site's)",
        "Team admins (`team.policy.manage`).",
      ],
      [
        "get",
        "/v1/team/policy/rules",
        "List the team's tool policy rules",
        "Team members (`team.read`).",
      ],
      [
        "post",
        "/v1/team/policy/rules",
        "Add a team tool policy rule",
        "Team admins (`team.policy.manage`).",
      ],
      [
        "delete",
        "/v1/team/policy/rules/{id}",
        "Delete a team tool policy rule",
        "Team admins (`team.policy.manage`).",
      ],
      [
        "put",
        "/v1/team/policy/rules/{id}",
        "Change a team tool policy rule",
        "Team admins (`team.policy.manage`).",
      ],
      [
        "get",
        "/v1/team/retention",
        "Get the team's retention period and any pending shortening",
        "Team members (`team.read`).",
      ],
      [
        "put",
        "/v1/team/retention",
        "Set the team's retention period within the site maximum",
        "Team admins (`team.retention.manage`). A shorter period applies after a 7-day grace period.",
      ],
      [
        "delete",
        "/v1/team/retention/pending",
        "Cancel the pending retention shortening",
        "Team admins (`team.retention.manage`).",
      ],
      [
        "get",
        "/v1/team/settings",
        "Get the team's chat settings (follow-up suggestions)",
        "Team members (`team.read`).",
      ],
      [
        "put",
        "/v1/team/settings",
        "Change the team's chat settings",
        "Team admins (`team.models.manage`). Audited.",
      ],
      [
        "get",
        "/v1/team/smart-starters",
        "Get the Workspace's Smart Starters switch and whether the site allows them",
        "Team members (`team.read`).",
      ],
      [
        "put",
        "/v1/team/smart-starters",
        "Turn the Workspace's Smart Starters on or off",
        "Team admins (`team.models.manage`). Refused (409) while the site does not allow them; turning off deletes the generated starters. Audited.",
      ],
      [
        "get",
        "/v1/team/smart-starters/chips",
        "List your Smart Starter chips for the new-conversation screen",
        "Team members (`team.read`). At most 4; resource chips only for what you can open now. Empty while the site forbids Smart Starters or the Workspace has them off.",
      ],
      [
        "get",
        "/v1/team/smart-starters/opt-out",
        "Get whether your conversations are kept out of the Workspace's Smart Starters",
        "Team members (`team.read`), their own setting.",
      ],
      [
        "put",
        "/v1/team/smart-starters/opt-out",
        "Keep your conversations out of the Workspace's Smart Starters, or let them count",
        "Team members (`team.read`), their own setting. Audited.",
      ],
      [
        "get",
        "/v1/team/sso-mappings",
        "List the single sign-on access mappings that target the team (read-only)",
        "Team admins (`team.members.manage`). Site admins edit them.",
      ],
      [
        "get",
        "/v1/team/usage",
        "Get the team's usage dashboard data",
        "Team admins (`team.budgets.manage`).",
      ],
    ],
  },
];

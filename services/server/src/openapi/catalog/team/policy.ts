import type { CatalogEntry } from "../build.js";

export const policyEntries: readonly CatalogEntry[] = [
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
];

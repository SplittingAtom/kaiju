import type { CatalogEntry } from "../build.js";

export const egressEntries: readonly CatalogEntry[] = [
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
];

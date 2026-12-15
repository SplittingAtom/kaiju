import type { CatalogArea } from "./build.js";
import { siteComplianceDetails } from "./details/site-compliance.js";
import { siteAttentionDetails } from "./details/admin-attention.js";
import { siteSummaryDetails } from "./details/admin-summary.js";
import { sitePeopleDetails } from "./details/site-people.js";

const MANAGE = "Site admins (`site.users.manage`).";
const SETTINGS = "Site admins (`site.settings.manage`).";
/** KOBE-813: creation and rotation share one limit per admin. */
const SCIM_TOKEN_LIMIT =
  "429 `rate_limited` past 10 creations and rotations per Site admin an hour (`Retry-After`).";
const BG = "Site admins (`site.break_glass.request`).";
const BG_APPROVE =
  "Site admins who may approve (`site.break_glass.approve`); a second admin decides.";
const HOLD = "Site admins (`site.legal_hold.manage`); placing and releasing need a second admin.";
const RETENTION = "Site admins (`site.retention.manage`).";
const AUDIT = "Site admins (`site.audit.read`).";
const TEAMS = "Site admins (`site.teams.manage`).";
const DELETE =
  "Site admins (`site.teams.delete`), narrowed by the approval rule (enforced by the database). No option deactivates an account.";

/** OpenAPI catalog: Site people and compliance (KOBE-727; routes in `routes/site-*.ts`). */
export const sitePeopleAreas: readonly CatalogArea[] = [
  {
    tag: "Site: people",
    description:
      "Site console administration of people and the install: teams and their members, users, " +
      "invitations, site roles and grants, SSO and SCIM, site settings, branding and isolation. " +
      "For site admins.",
    detailed: true,
    details: { ...sitePeopleDetails, ...siteAttentionDetails, ...siteSummaryDetails },
    entries: [
      ["get", "/v1/site/teams", "List every team on the site", TEAMS],
      ["post", "/v1/site/teams", "Create a team", TEAMS],
      [
        "patch",
        "/v1/site/teams/{teamId}",
        "Rename or update a team",
        "Site admins (`site.teams.manage`). The slug is immutable.",
      ],
      [
        "get",
        "/v1/site/teams/{teamId}/candidates",
        "Search users who could be added to a team",
        TEAMS,
      ],
      ["get", "/v1/site/teams/{teamId}/members", "List a team's members", TEAMS],
      [
        "post",
        "/v1/site/teams/{teamId}/members",
        "Add existing users to a team directly",
        "Site admins (`site.teams.manage`). Audited in the team's log.",
      ],
      [
        "delete",
        "/v1/site/teams/{teamId}/members/{userId}",
        "Remove a member from a team",
        "Site admins (`site.teams.manage`). Refused for the caller's own membership.",
      ],
      [
        "patch",
        "/v1/site/teams/{teamId}/members/{userId}",
        "Change a member's team role",
        "Site admins (`site.teams.manage`). Refused for the caller's own membership.",
      ],
      [
        "post",
        "/v1/site/teams/{teamId}/members/{userId}/take-over",
        "Take over a provider-managed team membership",
        "Site admins (`site.teams.manage`).",
      ],
      [
        "get",
        "/v1/site/teams/{teamId}/deletion",
        "A Workspace's deletion: state, request, approval, blockers and allowed actions",
        DELETE,
      ],
      [
        "post",
        "/v1/site/teams/{teamId}/deletion",
        "Request a Workspace's deletion (reason and slug as confirmation)",
        `${DELETE} Emails the Site admins and the Workspace's admins.`,
      ],
      [
        "post",
        "/v1/site/teams/{teamId}/deletion/approve",
        "Approve a Workspace's deletion: read-only for the grace period, then deleted",
        `${DELETE} A second Site admin, or the requester on a single-admin site (flagged); the owner under \`owner_only\`. Stops runs, pauses schedules, hibernates sandboxes, revokes run tokens and invitations, expires approvals and egress requests; notices to every member.`,
      ],
      ["post", "/v1/site/teams/{teamId}/deletion/deny", "Deny a deletion request", DELETE],
      [
        "post",
        "/v1/site/teams/{teamId}/deletion/withdraw",
        "Withdraw your own deletion request",
        DELETE,
      ],
      [
        "post",
        "/v1/site/teams/{teamId}/deletion/confirm",
        "Confirm a deletion again after a legal hold was released",
        DELETE,
      ],
      [
        "post",
        "/v1/site/teams/{teamId}/deletion/cancel",
        "Cancel a Workspace's deletion during the grace period (reason)",
        "Any Site admin, alone (`site.teams.delete_cancel`). Schedules resume; virtual keys are re-created.",
      ],
      ["get", "/v1/site/users", "List every user on the site", MANAGE],
      [
        "get",
        "/v1/site/users/sign-in-protection",
        "Accounts whose sign-in is slowed down, and unknown client IP sightings",
        MANAGE,
      ],
      ["post", "/v1/site/users/{userId}/deactivate", "Deactivate a user account", MANAGE],
      [
        "post",
        "/v1/site/users/{userId}/portable-memory/purge",
        "Purge a person's portable memory",
        "Site admins (`site.users.manage`). Needs the person's email as typed confirmation; call again to continue.",
      ],
      [
        "post",
        "/v1/site/users/{userId}/reactivate",
        "Reactivate a deactivated user account",
        MANAGE,
      ],
      ["get", "/v1/site/invites", "List site invitations", MANAGE],
      ["post", "/v1/site/invites", "Invite someone to the site", MANAGE],
      ["delete", "/v1/site/invites/{id}", "Revoke an invitation", MANAGE],
      ["post", "/v1/site/invites/{id}/resend", "Resend an invitation email", MANAGE],
      ["get", "/v1/site/roles", "List users holding a site role", MANAGE],
      [
        "put",
        "/v1/site/roles/{userId}",
        "Set a user's site role",
        "Site admins (`site.roles.manage`).",
      ],
      ["get", "/v1/site/roles/grants", "List site grants held beside the role ladder", MANAGE],
      [
        "delete",
        "/v1/site/roles/grants/{userId}/{grant}",
        "Take a site grant from a user",
        "Site admins (`site.grants.manage`).",
      ],
      [
        "put",
        "/v1/site/roles/grants/{userId}/{grant}",
        "Give a user a site grant",
        "Site admins (`site.grants.manage`).",
      ],
      [
        "post",
        "/v1/site/roles/transfer-ownership",
        "Transfer site ownership to another admin",
        "The Owner (`site.ownership.transfer`).",
      ],
      ["get", "/v1/site/sso/mappings", "List SSO group-to-team mappings", MANAGE],
      ["get", "/v1/site/sso/providers", "List SSO providers", MANAGE],
      ["post", "/v1/site/sso/providers", "Register an SSO provider", MANAGE],
      ["delete", "/v1/site/sso/providers/{id}", "Delete an SSO provider", MANAGE],
      ["get", "/v1/site/sso/providers/{id}", "Get an SSO provider", MANAGE],
      ["patch", "/v1/site/sso/providers/{id}", "Update an SSO provider", MANAGE],
      [
        "get",
        "/v1/site/sso/providers/{id}/scim",
        "Show a provider's SCIM endpoint and tokens",
        MANAGE,
      ],
      [
        "post",
        "/v1/site/sso/providers/{id}/scim/tokens",
        "Create a SCIM token for a provider",
        `${MANAGE} ${SCIM_TOKEN_LIMIT}`,
      ],
      [
        "post",
        "/v1/site/sso/providers/{id}/scim/tokens/{tokenId}/revoke",
        "Revoke a SCIM token",
        MANAGE,
      ],
      [
        "post",
        "/v1/site/sso/providers/{id}/scim/tokens/{tokenId}/rotate",
        "Rotate a SCIM token",
        `${MANAGE} ${SCIM_TOKEN_LIMIT}`,
      ],
      [
        "post",
        "/v1/site/sso/providers/{id}/test",
        "Test a saved SSO provider's discovery",
        "Site admins (`site.users.manage`). Rate limited.",
      ],
      [
        "post",
        "/v1/site/sso/providers/{providerId}/mappings",
        "Add an SSO group mapping to a provider",
        MANAGE,
      ],
      [
        "delete",
        "/v1/site/sso/providers/{providerId}/mappings/{mappingId}",
        "Remove an SSO group mapping",
        MANAGE,
      ],
      [
        "post",
        "/v1/site/sso/providers/test",
        "Test SSO provider settings before saving",
        "Site admins (`site.users.manage`). Rate limited.",
      ],
      [
        "delete",
        "/v1/site/sso/users/{userId}/link-expectations/{providerId}",
        "Remove a user's expected SSO link",
        MANAGE,
      ],
      [
        "put",
        "/v1/site/sso/users/{userId}/link-expectations/{providerId}",
        "Expect a user to link an SSO provider",
        MANAGE,
      ],
      ["get", "/v1/site/sso/users/{userId}/links", "List a user's SSO links", MANAGE],
      [
        "delete",
        "/v1/site/sso/users/{userId}/links/{providerId}",
        "Unlink a user from an SSO provider",
        MANAGE,
      ],
      ["get", "/v1/site/settings", "Read site settings", SETTINGS],
      [
        "put",
        "/v1/site/settings",
        "Change site settings",
        "Site admins (`site.settings.manage`). Audited; only the Owner may lower the two-factor " +
          "requirement or change `workspaceDeletionRule` (who may delete a Workspace).",
      ],
      ["delete", "/v1/site/branding/assets/{kind}", "Remove a branding asset", SETTINGS],
      ["put", "/v1/site/branding/assets/{kind}", "Upload a branding asset", SETTINGS],
      [
        "post",
        "/v1/site/branding/reset",
        "Reset branding to the install defaults",
        "Site admins (`site.settings.manage`). Audited.",
      ],
      ["get", "/v1/site/isolation", "Show the sandbox isolation status", SETTINGS],
      ["post", "/v1/site/isolation/check", "Re-run the sandbox isolation check", SETTINGS],
      ["get", "/v1/site/health", "Show install checks for the Site console", SETTINGS],
      [
        "get",
        "/v1/site/system-health",
        "Show the System health page",
        "Owner and Admins (`site.health.view`, KOBE-931): the overall status, the five cards and " +
          "every check with its threshold in force and 24 h strip, from the runner's record (runs no check).",
      ],
      [
        "get",
        "/v1/site/system-health/details",
        "Show the System health Details tables",
        "Owner and Admins (`site.health.view`): per node and per Kaiju service, node names and image tags only.",
      ],
      [
        "post",
        "/v1/site/system-health/refresh",
        "Re-run the fast System health checks",
        "Owner and Admins (`site.health.view`). At most once per 30 s for the whole Site; inside " +
          "that window it answers the latest results with `refreshed: false`. Not audited.",
      ],
      [
        "put",
        "/v1/site/system-health/test-override",
        "Set the test-only threshold override",
        "Test installs only (`systemHealth.testOverrides.enabled`, else 404); Site admins " +
          "(`site.settings.manage`). Expires after at most 15 minutes. Audited.",
      ],
      [
        "delete",
        "/v1/site/system-health/test-override",
        "Clear the test-only threshold override",
        "Test installs only (else 404); Site admins (`site.settings.manage`). Audited.",
      ],
      [
        "get",
        "/v1/site/attention",
        "Count what needs a Site admin's attention",
        "Site admins, Skill reviewers and Site memory stewards: only the queues they may act on (KOBE-850).",
      ],
      [
        "get",
        "/v1/site/summary",
        "Summarise every Workspace's figures and the system health",
        "Site admins (`site.usage.read`; the system health tile needs `site.settings.manage`). " +
          "KOBE-852: Workspaces summed, the top five by spend and by failure rate, and the " +
          "minimal system checks; rate limited per user (20 a minute), cached for 60 s.",
      ],
      [
        "get",
        "/v1/site/sessions",
        "Show active sessions per Workspace with CPU and memory, and node usage",
        "Site admins (`site.usage.read`). KOBE-851: polled by the Site console home; rate limited " +
          "per user (20 a minute) and backed by metrics cached for 15 s. Usage is null with a " +
          "`metrics.reason` when the cluster's metrics API is not available.",
      ],
    ],
  },
  {
    tag: "Site: compliance",
    description:
      "Audit log, break-glass access, legal holds and retention for site admins. Break-glass " +
      "and holds need a second admin to approve.",
    detailed: true,
    details: siteComplianceDetails,
    entries: [
      ["get", "/v1/site/audit", "List audit events across the site", AUDIT],
      ["get", "/v1/site/audit/events/{id}", "Show one audit event (a permalink)", AUDIT],
      [
        "get",
        "/v1/site/audit/export",
        "Download the audit log as CSV or JSONL",
        "Site admins (`site.audit.read`). File download; rate limited.",
      ],
      ["get", "/v1/site/audit/forwarding", "Show audit forwarding health", AUDIT],
      [
        "get",
        "/v1/site/audit/integrity",
        "Verify the audit chain and return its head",
        "Site admins (`site.audit.read`). Rate limited.",
      ],
      ["get", "/v1/site/break-glass", "List break-glass requests", BG],
      [
        "post",
        "/v1/site/break-glass",
        "Request break-glass access to a team's threads",
        "Site admins (`site.break_glass.request`). Answers 201.",
      ],
      ["get", "/v1/site/break-glass/{id}", "Get a break-glass request", BG],
      ["post", "/v1/site/break-glass/{id}/approve", "Approve a break-glass request", BG_APPROVE],
      ["post", "/v1/site/break-glass/{id}/deny", "Deny a break-glass request", BG_APPROVE],
      ["post", "/v1/site/break-glass/{id}/revoke", "Revoke a break-glass grant", BG],
      [
        "get",
        "/v1/site/break-glass/{id}/threads",
        "List threads readable under an active grant",
        "Read-only, only while the grant is active.",
      ],
      [
        "get",
        "/v1/site/break-glass/{id}/threads/{threadId}",
        "Read a thread under an active grant",
        "Read-only, only while the grant is active.",
      ],
      [
        "get",
        "/v1/site/break-glass/{id}/threads/{threadId}/entries",
        "Read a thread's entries under an active grant",
        "Read-only, only while the grant is active.",
      ],
      ["get", "/v1/site/portable-break-glass", "List break-glass requests for portable memory", BG],
      [
        "post",
        "/v1/site/portable-break-glass",
        "Request break-glass access to a person's portable memory",
        "Site admins (`site.break_glass.request`). Answers 201.",
      ],
      [
        "get",
        "/v1/site/portable-break-glass/{id}",
        "Get a portable-memory break-glass request",
        BG,
      ],
      [
        "post",
        "/v1/site/portable-break-glass/{id}/approve",
        "Approve a portable-memory break-glass request",
        BG_APPROVE,
      ],
      [
        "post",
        "/v1/site/portable-break-glass/{id}/deny",
        "Deny a portable-memory break-glass request",
        BG_APPROVE,
      ],
      [
        "get",
        "/v1/site/portable-break-glass/{id}/items",
        "List memory items readable under an active grant",
        "Read-only, only while the grant is active.",
      ],
      [
        "get",
        "/v1/site/portable-break-glass/{id}/items/{itemId}",
        "Read a memory item under an active grant",
        "Read-only, only while the grant is active.",
      ],
      [
        "post",
        "/v1/site/portable-break-glass/{id}/revoke",
        "Revoke a portable-memory break-glass grant",
        BG,
      ],
      ["get", "/v1/site/legal-hold", "List Workspace legal holds", HOLD],
      [
        "post",
        "/v1/site/legal-hold",
        "Request a legal hold on a Workspace",
        "Site admins (`site.legal_hold.manage`). Needs a second admin; answers 201.",
      ],
      ["get", "/v1/site/legal-hold/{id}", "Get a legal hold", HOLD],
      ["post", "/v1/site/legal-hold/{id}/approve", "Approve a legal hold request", HOLD],
      ["post", "/v1/site/legal-hold/{id}/deny", "Deny a legal hold request", HOLD],
      ["post", "/v1/site/legal-hold/{id}/release", "Request release of a legal hold", HOLD],
      ["post", "/v1/site/legal-hold/{id}/release/approve", "Approve release of a legal hold", HOLD],
      ["post", "/v1/site/legal-hold/{id}/release/deny", "Deny release of a legal hold", HOLD],
      ["post", "/v1/site/legal-hold/{id}/release/withdraw", "Withdraw a release request", HOLD],
      ["post", "/v1/site/legal-hold/{id}/withdraw", "Withdraw a legal hold request", HOLD],
      ["get", "/v1/site/site-legal-hold", "List site-wide memory legal holds", HOLD],
      [
        "post",
        "/v1/site/site-legal-hold",
        "Request a legal hold on Site memory",
        "Site admins (`site.legal_hold.manage`). Needs a second admin; answers 201.",
      ],
      ["get", "/v1/site/site-legal-hold/{id}", "Get a site-wide legal hold", HOLD],
      [
        "post",
        "/v1/site/site-legal-hold/{id}/approve",
        "Approve a site-wide legal hold request",
        HOLD,
      ],
      ["post", "/v1/site/site-legal-hold/{id}/deny", "Deny a site-wide legal hold request", HOLD],
      [
        "post",
        "/v1/site/site-legal-hold/{id}/release",
        "Request release of a site-wide hold",
        HOLD,
      ],
      [
        "post",
        "/v1/site/site-legal-hold/{id}/release/approve",
        "Approve release of a site-wide hold",
        HOLD,
      ],
      [
        "post",
        "/v1/site/site-legal-hold/{id}/release/deny",
        "Deny release of a site-wide hold",
        HOLD,
      ],
      [
        "post",
        "/v1/site/site-legal-hold/{id}/release/withdraw",
        "Withdraw a site-wide release request",
        HOLD,
      ],
      ["post", "/v1/site/site-legal-hold/{id}/withdraw", "Withdraw a site-wide hold request", HOLD],
      ["get", "/v1/site/retention", "Read the site's thread retention maximum", RETENTION],
      [
        "put",
        "/v1/site/retention",
        "Set the site's thread retention maximum",
        "Site admins (`site.retention.manage`). Lowering applies after a 7-day grace period; audited.",
      ],
      ["delete", "/v1/site/retention/pending", "Cancel a pending retention change", RETENTION],
    ],
  },
];

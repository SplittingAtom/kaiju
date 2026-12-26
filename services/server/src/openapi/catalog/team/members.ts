import type { CatalogEntry } from "../build.js";

export const membersEntries: readonly CatalogEntry[] = [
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
];

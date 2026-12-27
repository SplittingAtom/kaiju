import type { CatalogEntry } from "../build.js";

export const startersEntries: readonly CatalogEntry[] = [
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
    "/v1/team/context-starters",
    "Get the Workspace's suggestions-for-attachments switch and whether the site allows them",
    "Team members (`team.read`). On unless a Workspace admin turned it off.",
  ],
  [
    "put",
    "/v1/team/context-starters",
    "Turn the Workspace's suggestions for attachments on or off",
    "Team admins (`team.models.manage`). Turning off deletes the cached suggestions. Audited.",
  ],
  [
    "get",
    "/v1/team/context-starters/hide",
    "Get whether you hid the suggestions for your attachments, and whether they are on here",
    "Team members (`team.read`), their own setting.",
  ],
  [
    "put",
    "/v1/team/context-starters/hide",
    "Hide the suggestions for your attachments, or show them again",
    "Team members (`team.read`), their own setting. Audited.",
  ],
  [
    "get",
    "/v1/team/workspace-rail",
    "Get your Workspace Rail layout here: open sections and their heights",
    "Team members (`team.read`), their own layout. `layout` is null until they change it.",
  ],
  [
    "put",
    "/v1/team/workspace-rail",
    "Save your Workspace Rail layout here: open sections and their heights",
    "Team members (`team.read`), their own layout.",
  ],
  [
    "get",
    "/v1/team/smart-starters/chips",
    "List your Smart Starter chips for the new-conversation screen",
    "Team members (`team.read`). At most 4; resource chips only for what you can open now. Empty while the site forbids Smart Starters or the Workspace has them off.",
  ],
  [
    "get",
    "/v1/team/smart-starters/preview",
    "Preview the Workspace's Smart Starters: every starter, the popular resources and the last refresh",
    "Team admins (`team.models.manage`). Hidden suggestions included; resources are not filtered per viewer (the chips are).",
  ],
  [
    "post",
    "/v1/team/smart-starters/refresh",
    "Refresh the Workspace's Smart Starters now",
    "Team admins (`team.models.manage`). One model call billed to the Workspace; refused (409) while off, 429 while a refresh started less than 5 minutes ago, 502/503 when the model call fails or is not configured (the previous starters stay). Audited.",
  ],
  [
    "post",
    "/v1/team/smart-starters/starters",
    "Add a Smart Starter of your own wording, pinned first",
    "Team admins (`team.models.manage`). At most 4 per Workspace (409). Audited.",
  ],
  [
    "put",
    "/v1/team/smart-starters/starters/{id}/hidden",
    "Hide a generated Smart Starter suggestion, or show it again",
    "Team admins (`team.models.manage`). Generated suggestions only (409 for your own starters). Audited.",
  ],
  [
    "delete",
    "/v1/team/smart-starters/starters/{id}",
    "Delete a Smart Starter of your own wording",
    "Team admins (`team.models.manage`). Generated suggestions are hidden, not deleted (409). Audited.",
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
];

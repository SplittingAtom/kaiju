import type { CatalogEntry } from "../build.js";

export const connectorsEntries: readonly CatalogEntry[] = [
  [
    "get",
    "/v1/connector-prompts",
    "List the Site-approved prompts of the team's connectors and which ones the team offers",
    "Team members (`team.read`). KOBE-988.",
  ],
  [
    "put",
    "/v1/connector-prompts/{connectorId}",
    "Choose which approved prompts of a connector members may use as slash commands",
    "Team admins (`team.connectors.manage`). 422 `unknown_prompt` for a prompt not approved.",
  ],
  [
    "post",
    "/v1/connector-prompts/{connectorId}/expand",
    "Get an offered prompt's text for the member's composer",
    "Members (`team.chat`). Text only, at most 64 KiB; 422 `prompt_refused` with a reason. Never sends a message.",
  ],
  [
    "post",
    "/v1/connector-prompts/{connectorId}/complete",
    "Suggest values for one field of an offered prompt",
    "Members (`team.chat`). The connector's `completion/complete`, at most 100 values.",
  ],
  [
    "get",
    "/v1/connector-resources",
    "List the team's connectors with their resource switches (Site and Workspace)",
    "Team members (`team.read`). KOBE-1119.",
  ],
  [
    "put",
    "/v1/connector-resources/{connectorId}",
    "Turn a connector's resources off, or on again, for the team",
    "Team admins (`team.connectors.manage`). On by default once a Site admin turned them on (KOBE-1119).",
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
    "put",
    "/v1/team/connectors/{id}/member-site-credentials",
    "Let members use their Site credential for an enabled connector, or not",
    "Team admins (`team.connectors.manage`). Off: members need a credential in this team, with no fallback (KOBE-934). 404 when the team has not enabled it.",
  ],
  [
    "put",
    "/v1/team/connectors/{id}/app-grants",
    "Let one MCP App of the connector call one write tool",
    "Team admins (`team.connectors.manage`). 409 `confirm_required` for a destructive or unannotated tool without `confirm`, `not_exposed` when the team's exposure leaves the tool out (KOBE-642).",
  ],
  [
    "delete",
    "/v1/team/connectors/{id}/app-grants/{grantId}",
    "Take an MCP App's write grant back",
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
];

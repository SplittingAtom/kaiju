import { KAIJU_MCP_MODES, KAIJU_MCP_TEAM_LEVELS, connectorExposure } from "@kaiju/db";
import {
  bodySchema as enableConnectorBodySchema,
  kaijuLevelSchema,
  memberSiteCredentialsSchema,
} from "../../../../routes/team-connectors.js";
import { grantBodySchema } from "../../../../connectors/app-grants.js";
import {
  completeSchema as promptCompleteSchema,
  enableSchema as promptEnableSchema,
  expandSchema as promptExpandSchema,
} from "../../../../routes/connector-prompts.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { teamResourcesSchema } from "../../../../routes/connector-resources.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";

// --- Connectors -------------------------------------------------------------------------------

const teamConnectorTool = obj({
  pi_name: str,
  name: str,
  title: nullable(str),
  read_only: bool,
  open_world: bool,
  status: oneOfStrings("pinned", "drifted"),
  app: nullable(obj({ resource_uri: str, review: oneOfStrings("approved", "pending", "missing") })),
  model_visible: bool,
  app_visible: bool,
  annotations: obj({
    "readOnlyHint?": bool,
    "destructiveHint?": bool,
    "idempotentHint?": bool,
    "openWorldHint?": bool,
  }),
});

const appGrant = obj({ id: uuid, template_uri: str, tool: str, granted_at: dateTime });

const teamConnector = obj({
  id: uuid,
  name: str,
  auth_kind: oneOfStrings("oauth", "api_key", "none"),
  credential_source: oneOfStrings("member", "site"),
  site_key_ready: bool,
  status: oneOfStrings("active", "disabled"),
  icon_url: nullable(str),
  enabled: bool,
  exposure: nullable(oneOfStrings(...connectorExposure.enumValues)),
  enabled_tools: arr(str),
  member_site_credentials: bool,
  tools: arr(teamConnectorTool),
  apps: arr(obj({ uri: str, title: str })),
  app_grants: arr(appGrant),
  skills: int,
});

const KaijuTeamConnector = untyped(
  "KaijuTeamConnector",
  obj({
    kaiju: obj({
      connector_id: nullable(uuid),
      name: nullable(str),
      mode: oneOfStrings(...KAIJU_MCP_MODES),
      level: oneOfStrings(...KAIJU_MCP_TEAM_LEVELS),
      docs_tools: arr(str),
      admin_tools: arr(
        obj({ pi_name: str, title: str, scope: oneOfStrings("team", "site"), read_only: bool }),
      ),
    }),
  }),
);

export const connectorsDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/team/connectors": {
    response: untyped("TeamConnectorList", obj({ connectors: arr(teamConnector) })),
  },

  "delete /v1/team/connectors/{id}": {
    query: {
      expectedExposure: {
        type: "string",
        enum: [...connectorExposure.enumValues],
        description: "Disable only while the exposure is still this one.",
      },
    },
    status: 204,
    errors: ["404", "409"],
  },

  "put /v1/team/connectors/{id}": {
    body: named("EnableTeamConnectorBody", enableConnectorBodySchema),
    response: untyped("TeamConnectorEnvelope", obj({ connector: teamConnector })),
    errors: ["404", "409", "422"],
  },

  "put /v1/team/connectors/{id}/member-site-credentials": {
    body: named("MemberSiteCredentialsBody", memberSiteCredentialsSchema),
    response: untyped("TeamConnectorEnvelope", obj({ connector: teamConnector })),
    errors: ["400", "404"],
  },

  "put /v1/team/connectors/{id}/app-grants": {
    body: named("GrantAppToolBody", grantBodySchema),
    response: untyped("AppGrantEnvelope", obj({ grant: appGrant })),
    errors: ["404", "409", "422"],
  },

  "delete /v1/team/connectors/{id}/app-grants/{grantId}": {
    status: 204,
    errors: ["404"],
  },

  "get /v1/connector-prompts": {
    response: untyped(
      "ConnectorPromptList",
      obj({
        prompts: arr(
          obj({
            connector_id: uuid,
            connector_name: str,
            name: str,
            title: nullable(str),
            description: nullable(str),
            arguments: arr(
              obj({
                name: str,
                title: nullable(str),
                description: nullable(str),
                required: bool,
              }),
            ),
            enabled: bool,
          }),
        ),
      }),
    ),
  },

  "put /v1/connector-prompts/{connectorId}": {
    body: named("SetConnectorPromptsBody", promptEnableSchema),
    response: untyped("ConnectorPromptsEnabled", obj({ enabled: arr(str) })),
    errors: ["404", "422"],
  },

  "get /v1/connector-resources": {
    response: untyped(
      "TeamConnectorResources",
      obj({
        connectors: arr(
          obj({ connector_id: uuid, connector_name: str, site_enabled: bool, enabled: bool }),
        ),
      }),
    ),
  },

  "put /v1/connector-resources/{connectorId}": {
    body: named("SetTeamConnectorResourcesBody", teamResourcesSchema),
    response: untyped("TeamConnectorResourcesSet", obj({ enabled: bool })),
    errors: ["400", "404"],
  },

  "post /v1/connector-prompts/{connectorId}/expand": {
    body: named("ExpandConnectorPromptBody", promptExpandSchema),
    response: untyped("ConnectorPromptText", obj({ text: str })),
    errors: ["404", "409", "422", "429", "502"],
  },

  "post /v1/connector-prompts/{connectorId}/complete": {
    body: named("CompleteConnectorPromptBody", promptCompleteSchema),
    response: untyped("ConnectorPromptCompletion", obj({ values: arr(str), has_more: bool })),
    errors: ["404", "409", "422", "429", "502"],
  },

  "get /v1/team/connectors/kaiju": { response: KaijuTeamConnector },

  "put /v1/team/connectors/kaiju": {
    body: named("SetKaijuTeamLevelBody", kaijuLevelSchema),
    response: KaijuTeamConnector,
    errors: ["409"],
  },
};

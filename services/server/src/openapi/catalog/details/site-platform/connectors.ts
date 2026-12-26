import {
  CONNECTOR_CREDENTIAL_SOURCES,
  PARAM_HEADER_FAULTS,
  UI_RESOURCE_FAILURES,
  UI_RESOURCE_PLACEMENTS,
  connectorExposure,
  pinnedToolAnnotationsSchema,
} from "@kaiju/db";
import { CONNECTOR_TOOL_EXPOSURES } from "@kaiju/protocol";
import { approveSchema } from "../../../../connectors/reapproval.js";
import {
  AUTH_KINDS,
  STATUSES,
  createSchema,
  updateSchema,
} from "../../../../connectors/registry.js";
import { putGrantSchema } from "../../../../connectors/grants.js";
import { setPlacementSchema } from "../../../../connectors/template-placement.js";
import { linkOriginsBodySchema } from "../../../../connectors/link-origins.js";
import { elicitationSwitchSchema } from "../../../../connectors/elicitation-switch.js";
import { toolExposureSettingSchema } from "../../../../connectors/tool-exposure-setting.js";
import { approveTemplatesSchema } from "../../../../connectors/template-review.js";
import { reviewSchema as promptReviewSchema } from "../../../../routes/site-connectors/prompts.js";
import {
  resourcesSwitchSchema,
  templateReviewSchema,
} from "../../../../routes/site-connectors/resources.js";
import { PIN_MESSAGES } from "../../../../routes/connector-messages.js";
import { jsonSchemaOf, named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";

/**
 * Request and response schemas of the "Site: platform" catalog area (KOBE-771): site MCP
 * connectors, model providers and catalog, policy rules, the egress ceiling, budgets and usage.
 * Bodies are the zod schemas the routes validate with; answers the routes build by hand are
 * `untyped(...)` with the fields the handlers (and the stores they call) send.
 */

// --- Connectors ------------------------------------------------------------------------------

const connectorView = obj({
  id: uuid,
  name: str,
  url: str,
  iconUrl: nullable(str),
  authKind: oneOfStrings(...AUTH_KINDS),
  credentialSource: oneOfStrings(...CONNECTOR_CREDENTIAL_SOURCES),
  siteKeyHint: nullable(str),
  siteKeyStale: bool,
  status: oneOfStrings(...STATUSES),
  toolCount: int,
  driftedCount: int,
  templatesDriftedCount: int,
  templatesCount: int,
  skillsCount: int,
  skillsWaitingCount: int,
  resourceTemplatesCount: int,
  resourceTemplatesWaitingCount: int,
  refreshSkipped: nullable(str),
  refreshedAt: nullable(dateTime),
  templatesSkipped: nullable(str),
  protocolEra: nullable(str),
  protocolVersion: nullable(str),
  linkOrigins: arr(str),
  elicitationEnabled: bool,
  toolExposure: oneOfStrings(...CONNECTOR_TOOL_EXPOSURES),
  createdAt: dateTime,
  updatedAt: dateTime,
});

/** `pinBody`: what pinning did (Kaiju's own sentence on failure, never the server's text). */
const pinResult = {
  anyOf: [
    obj({ ok: { type: "boolean", const: true }, tools: int, "templates?": int }),
    obj({
      ok: { type: "boolean", const: false },
      failure: oneOfStrings(...Object.keys(PIN_MESSAGES)),
      message: str,
    }),
  ],
};

const ConnectorEnvelope = untyped("SiteConnectorEnvelope", obj({ connector: connectorView }));

const ConnectorWithPin = untyped(
  "SiteConnectorWithPin",
  obj({ connector: connectorView, "pin?": pinResult }),
);

const toolDefinition = {
  title: str,
  description: str,
  inputSchema: { type: "object", description: "The tool's JSON Schema for its input." },
  annotations: jsonSchemaOf(pinnedToolAnnotationsSchema, "output"),
  ui: obj({ "resourceUri?": str, "visibility?": arr(str) }),
  headers: arr(obj({ argument: str, header: str })),
};

const toolDefinitionSchema = obj({
  "title?": toolDefinition.title,
  description: toolDefinition.description,
  inputSchema: toolDefinition.inputSchema,
  annotations: toolDefinition.annotations,
  "ui?": toolDefinition.ui,
  "headers?": toolDefinition.headers,
});

const toolReview = obj({
  name: str,
  status: oneOfStrings("pinned", "drifted"),
  change: nullable(oneOfStrings("changed", "added")),
  "approved?": toolDefinitionSchema,
  "live?": obj({
    "title?": toolDefinition.title,
    description: toolDefinition.description,
    inputSchema: toolDefinition.inputSchema,
    annotations: toolDefinition.annotations,
    "ui?": toolDefinition.ui,
    "headers?": toolDefinition.headers,
    sha256: str,
  }),
});

const templateVersionFields = {
  sha256: str,
  pinnedHash: str,
  bytes: int,
  mimeType: str,
  meta: {
    type: "object",
    description: "The declared `_meta.ui` (csp, permissions, domain, prefersBorder), as pinned.",
  },
};

const templateVersion = obj(templateVersionFields);

const templateReview = obj({
  uri: str,
  status: oneOfStrings("pinned", "drifted"),
  change: nullable(oneOfStrings("changed", "added", "invalid")),
  "approved?": templateVersion,
  "live?": templateVersion,
  "invalid?": oneOfStrings(...UI_RESOURCE_FAILURES),
  placement: oneOfStrings(...UI_RESOURCE_PLACEMENTS),
});

const sourceVersion = obj({ ...templateVersionFields, html: str });

const reprobeOutcome = obj({
  status: oneOfStrings("unchanged", "drifted", "pinned"),
  "changed?": int,
  "added?": int,
  "removed?": int,
  "tools?": int,
  "templates?": {
    description: "`pinned`: how many templates were pinned; `drifted`: template changes to review.",
    anyOf: [int, obj({ changed: int, added: int, removed: int, invalid: int })],
  },
  message: str,
});

const approvedNames = (name: string) => untyped(name, obj({ approved: arr(str) }));

export const connectorsDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/site/connectors": {
    response: untyped("SiteConnectorList", obj({ connectors: arr(connectorView) })),
  },

  "post /v1/site/connectors": {
    body: named("CreateSiteConnectorBody", createSchema),
    status: 201,
    response: ConnectorWithPin,
    responseDescription: "Registered; `pin` says whether its tools were probed and pinned.",
    errors: ["409", "422"],
  },

  "delete /v1/site/connectors/{id}": {
    response: untyped(
      "SiteConnectorRemoval",
      obj({ removed: bool, soft: bool, teams: int, message: str }),
    ),
    responseDescription:
      "Soft-deleted: kept disabled, its name reserved; `teams` had it enabled when removed.",
    errors: ["404"],
  },

  "get /v1/site/connectors/{id}": { response: ConnectorEnvelope, errors: ["404"] },

  "patch /v1/site/connectors/{id}": {
    body: named("UpdateSiteConnectorBody", updateSchema),
    response: ConnectorWithPin,
    errors: ["404", "409", "422"],
  },

  "post /v1/site/connectors/{id}/pin": {
    body: null,
    response: untyped("SiteConnectorPin", obj({ connector: connectorView, pin: pinResult })),
    responseDescription:
      "Pinned (or already pinned); the same body comes with 502 when the probe failed.",
    errors: ["404", "502"],
  },

  "post /v1/site/connectors/{id}/refresh": {
    body: null,
    response: untyped(
      "SiteConnectorRefresh",
      obj({ refresh: reprobeOutcome, connector: connectorView }),
    ),
    errors: ["404", "409", "429", "502"],
  },

  "delete /v1/site/connectors/{id}/site-key": { status: 204, errors: ["404"] },

  "put /v1/site/connectors/{id}/site-key": {
    body: named("SiteConnectorKeyBody", putGrantSchema),
    response: untyped(
      "SiteConnectorKeySet",
      obj({ connector: connectorView, replaced: bool, "pin?": pinResult }),
    ),
    errors: ["404", "409", "503"],
  },

  "get /v1/site/connectors/{id}/teams": {
    response: untyped(
      "SiteConnectorTeamList",
      obj({
        teams: arr(
          obj({
            id: uuid,
            name: str,
            slug: str,
            exposure: oneOfStrings(...connectorExposure.enumValues),
            enabled_tools: int,
          }),
        ),
      }),
    ),
    errors: ["404"],
  },

  "get /v1/site/connectors/{id}/prompts": {
    response: untyped(
      "SiteConnectorPromptReviews",
      obj({
        skipped: nullable(str),
        prompts: arr(
          obj({
            name: str,
            state: oneOfStrings("proposed", "approved", "drifted", "rejected"),
            definition: nullable(obj({})),
            hash: str,
            proposed: nullable(obj({ definition: obj({}), hash: str })),
            reviewed_at: nullable(dateTime),
            listed_at: dateTime,
          }),
        ),
      }),
    ),
    errors: ["404"],
  },

  "post /v1/site/connectors/{id}/prompts/review": {
    body: named("ReviewSiteConnectorPromptBody", promptReviewSchema),
    response: untyped(
      "SiteConnectorPromptReviewed",
      obj({ name: str, state: oneOfStrings("proposed", "approved", "drifted", "rejected") }),
    ),
    errors: ["404", "409"],
  },

  "get /v1/site/connectors/{id}/resources": {
    response: untyped(
      "SiteConnectorResources",
      obj({
        enabled: bool,
        listed: nullable(int),
        skipped: nullable(str),
        templates: arr(
          obj({
            id: uuid,
            uri_template: str,
            state: oneOfStrings("pending", "approved", "disabled"),
            definition: nullable(obj({})),
            definition_text: nullable(str),
            hash: str,
            proposed: nullable(obj({ definition: obj({}), definition_text: str, hash: str })),
            approved_at: nullable(dateTime),
            listed_at: dateTime,
          }),
        ),
      }),
    ),
    errors: ["404"],
  },

  "put /v1/site/connectors/{id}/resources": {
    body: named("SiteConnectorResourcesBody", resourcesSwitchSchema),
    response: untyped("SiteConnectorResourcesSet", obj({ enabled: bool })),
    errors: ["400", "404"],
  },

  "post /v1/site/connectors/{id}/resource-templates/review": {
    body: named("ReviewSiteConnectorResourceTemplateBody", templateReviewSchema),
    response: untyped(
      "SiteConnectorResourceTemplateReviewed",
      obj({ template_id: uuid, state: oneOfStrings("pending", "approved", "disabled") }),
    ),
    errors: ["400", "404", "409"],
  },

  "get /v1/site/connectors/{id}/templates": {
    response: untyped("SiteConnectorTemplateReviews", obj({ templates: arr(templateReview) })),
    errors: ["404"],
  },

  "post /v1/site/connectors/{id}/templates/approve": {
    body: named("ApproveSiteConnectorTemplatesBody", approveTemplatesSchema),
    response: approvedNames("SiteConnectorTemplatesApproved"),
    errors: ["404", "409"],
  },

  "get /v1/site/connectors/{id}/templates/frame": {
    query: {
      uri: { type: "string", description: "The template's ui:// URI." },
      version: { type: "string", enum: ["live", "approved"], description: "Which bytes." },
      sha256: {
        type: "string",
        description: "The hash the source read showed; another one is 409 `stale`.",
      },
    },
    requiredQuery: ["uri", "version"],
    produces: "text/html",
    responseDescription: "The template in the app frame's document (sandboxed, header CSP).",
    errors: ["404", "409"],
  },

  "put /v1/site/connectors/{id}/templates/placement": {
    body: named("SiteConnectorTemplatePlacementBody", setPlacementSchema),
    response: untyped(
      "SiteConnectorTemplatePlacement",
      obj({ uri: str, placement: oneOfStrings(...UI_RESOURCE_PLACEMENTS) }),
    ),
    errors: ["404"],
  },

  "put /v1/site/connectors/{id}/link-origins": {
    body: named("SiteConnectorLinkOriginsBody", linkOriginsBodySchema),
    response: untyped("SiteConnectorLinkOrigins", obj({ origins: arr(str) })),
    responseDescription: "The list as stored: trimmed, lowercased, without duplicates.",
    errors: ["400", "404"],
  },

  "put /v1/site/connectors/{id}/elicitation": {
    body: named("SiteConnectorElicitationBody", elicitationSwitchSchema),
    response: untyped("SiteConnectorElicitation", obj({ enabled: bool })),
    errors: ["400", "404"],
  },

  "put /v1/site/connectors/{id}/tool-exposure": {
    body: named("SiteConnectorToolExposureBody", toolExposureSettingSchema),
    response: untyped(
      "SiteConnectorToolExposure",
      obj({ tool_exposure: oneOfStrings(...CONNECTOR_TOOL_EXPOSURES) }),
    ),
    responseDescription:
      "The setting as stored. `auto` defers the connector's tools when a run is offered more than 15 of them.",
    errors: ["400", "404"],
  },

  "get /v1/site/connectors/{id}/templates/source": {
    query: { uri: { type: "string", description: "The template's ui:// URI." } },
    requiredQuery: ["uri"],
    response: untyped(
      "SiteConnectorTemplateSource",
      obj({ source: obj({ uri: str, "approved?": sourceVersion, "live?": sourceVersion }) }),
    ),
    responseDescription: "The template's bytes as JSON text (never served as a page).",
    errors: ["404"],
  },

  "get /v1/site/connectors/{id}/tools": {
    response: untyped(
      "SiteConnectorToolReviews",
      obj({
        tools: arr(toolReview),
        excluded: arr(
          obj({ name: str, reason: oneOfStrings(...PARAM_HEADER_FAULTS), "argument?": str }),
        ),
      }),
    ),
    errors: ["404"],
  },

  "post /v1/site/connectors/{id}/tools/approve": {
    body: named("ApproveSiteConnectorToolsBody", approveSchema),
    response: approvedNames("SiteConnectorToolsApproved"),
    errors: ["404", "409"],
  },
};

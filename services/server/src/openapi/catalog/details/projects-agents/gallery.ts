import { z } from "zod";
import { connectorExposure } from "@kaiju/db";
import { galleryMetricsResponseSchema } from "@kaiju/protocol";
import { versionsQuerySchema } from "../../../../agents/schemas.js";
import { bodySchema as galleryEvalBodySchema } from "../../../../routes/site-gallery.js";
import { teamModelResponseSchema } from "../../../models.js";
import { jsonSchemaOf, named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import {
  AgentEvalStarted,
  AgentPublished,
  AgentSkillUpdates,
  AgentVersionDetail,
  AgentVersionList,
  agentDetailProps,
  agentFrontmatter,
  agentSummaryProps,
  agentWarnings,
  GalleryScoreList,
} from ".././agent-shapes.js";
import {
  AgentDraftBody,
  AgentMemoryBody,
  AgentRollbackBody,
  AgentPublishBody,
  AgentPublishPlan,
  PUBLISH_GATE_NOTE,
  DRAFT_HELD_SAVE,
  agentDraftDetails,
  PUBLISH_ERRORS,
  IF_MATCH,
  DRAFT_MEDIA,
} from "./shared.js";

// -------------------------------------------------------------------------------- Site: gallery

const galleryState = obj({
  key: nullable(str),
  generation: nullable(int),
  customized: bool,
  customizedAt: nullable(dateTime),
  customizedBy: nullable(uuid),
  customizedFromGeneration: nullable(int),
  updateAvailable: bool,
});

const GalleryAgent = untyped(
  "GalleryAgentWithWarnings",
  obj({
    agent: obj({ ...agentDetailProps, gallery: nullable(galleryState) }),
    warnings: agentWarnings,
  }),
);

const definitionSide = {
  frontmatter: agentFrontmatter,
  prompt: str,
  file: { type: "string", description: "The definition as an agent markdown file." },
};

const galleryTool = obj({
  pi_name: str,
  name: str,
  title: nullable(str),
  read_only: bool,
  open_world: bool,
  status: oneOfStrings("pinned", "drifted"),
  app: nullable(obj({ resource_uri: str, review: oneOfStrings("approved", "pending", "missing") })),
  model_visible: bool,
});

const galleryConnector = obj({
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
  tools: arr(galleryTool),
});

/** The site catalog as `TeamModels` items without the team's thinking fields; no default. */
const builderModels = jsonSchemaOf(
  z.strictObject({
    models: z.array(teamModelResponseSchema.omit({ thinking_max: true, thinking_in_team: true })),
    default: z.null(),
  }),
  "output",
);

export const galleryDetails: Readonly<Record<string, CatalogDetail>> = {
  ...agentDraftDetails("/v1/site/gallery/agents", false),

  "get /v1/site/gallery/agents": {
    response: untyped(
      "GalleryAgentList",
      obj({
        agents: arr(obj({ ...agentSummaryProps, gallery: nullable(galleryState) })),
      }),
    ),
  },

  "get /v1/site/gallery/agents/{id}": { response: GalleryAgent, errors: ["404"] },

  "put /v1/site/gallery/agents/{id}": {
    body: AgentDraftBody,
    rawBody: DRAFT_MEDIA,
    response: GalleryAgent,
    otherSuccess: DRAFT_HELD_SAVE,
    responseDescription: "The saved draft; the agent is marked Customized.",
    errors: ["404", "409", "413", "415", ...IF_MATCH],
  },

  "get /v1/site/gallery/agents/{id}/compare": {
    response: untyped(
      "GalleryAgentComparison",
      obj({
        gallery: galleryState,
        repository: nullable(obj({ generation: int, ...definitionSide })),
        current: nullable(obj({ version: int, ...definitionSide })),
      }),
    ),
    errors: ["404"],
  },

  "post /v1/site/gallery/agents/{id}/eval": {
    body: named("GalleryEvalBody", galleryEvalBodySchema),
    status: 202,
    response: AgentEvalStarted,
    responseDescription: "Evaluating; the score appears in `/scores` when the eval finishes.",
    errors: ["404", "409", "422", "503"],
  },

  "get /v1/site/gallery/agents/{id}/export": {
    produces: "text/markdown",
    responseDescription: "The agent file as an attachment (`<slug>.md`).",
    errors: ["404"],
  },

  "post /v1/site/gallery/agents/{id}/memory": {
    body: AgentMemoryBody,
    status: 201,
    response: AgentPublished,
    errors: [...PUBLISH_ERRORS],
  },

  "post /v1/site/gallery/agents/{id}/publish": {
    body: AgentPublishBody,
    status: 201,
    response: AgentPublished,
    responseDescription: `Published as a new version. A gallery version reaches the site, so it needs Orbit (KOBE-1033): name \`orbitTeamId\` or override. ${PUBLISH_GATE_NOTE}`,
    otherSuccess: {
      "202": {
        response: AgentEvalStarted,
        description: "Orbit runs first: published once it passes.",
      },
    },
    errors: [...PUBLISH_ERRORS, "422", "503", ...IF_MATCH],
  },

  "get /v1/site/gallery/agents/{id}/publish-plan": {
    response: AgentPublishPlan,
    responseDescription: "As for team agents; `orbitTeamId` names the Workspace Orbit runs in.",
    errors: ["403", "404", "409"],
  },

  "post /v1/site/gallery/agents/{id}/reset": {
    body: null,
    response: GalleryAgent,
    responseDescription:
      "Re-attached to the repository definition (seeded now as a new version when it can be). " +
      "409 `not_customized` when it already follows it, `agent_archived` when archived.",
    errors: ["404", "409"],
  },

  "post /v1/site/gallery/agents/{id}/rollback": {
    body: AgentRollbackBody,
    status: 201,
    response: AgentPublished,
    errors: [...PUBLISH_ERRORS],
  },

  "get /v1/site/gallery/agents/{id}/skill-updates": {
    response: AgentSkillUpdates,
    responseDescription: "Gallery agents freeze no skills: `skills` is always empty.",
    errors: ["404"],
  },

  "get /v1/site/gallery/agents/{id}/versions": {
    query: versionsQuerySchema,
    response: AgentVersionList,
    responseDescription: "As for team agents; `score` is always null (gallery scores: `/scores`).",
    errors: ["404"],
  },

  "get /v1/site/gallery/agents/{id}/versions/{version}": {
    response: AgentVersionDetail,
    errors: ["404"],
  },

  "get /v1/site/gallery/agents/builder-options": {
    response: untyped(
      "GalleryBuilderOptions",
      obj({
        models: builderModels,
        connectors: arr(galleryConnector),
      }),
    ),
  },

  "get /v1/site/gallery/agents/scores": { response: GalleryScoreList },

  "get /v1/site/gallery/agents/metrics": {
    response: named("GalleryMetrics", galleryMetricsResponseSchema),
  },
};

import { z } from "zod";
import { SCHEDULE_PAUSED_BY } from "@kaiju/db";
import { inventoryQuerySchema } from "../../../../agents/inventory.js";
import { runnableQuerySchema } from "../../../../agents/runnable.js";
import {
  agentStatusSchema,
  createMetaSchema,
  listQuerySchema,
  versionCheckBodySchema,
  versionsQuerySchema,
} from "../../../../agents/schemas.js";
import {
  agentSuggestionAnswerSchema,
  agentSuggestionCheckSchema,
  agentSuggestionSettingSchema,
} from "../../../../routes/me-agent-suggestions.js";
import { memberDryRunSchema } from "../../../../routes/agents/dry-run.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import {
  arr,
  bool,
  dateTime,
  int,
  nullable,
  num,
  obj,
  oneOfStrings,
  str,
  uuid,
} from "../../json.js";
import {
  AgentEvalStarted,
  AgentPublished,
  AgentSkillUpdates,
  AgentVersionDetail,
  AgentVersionList,
  AgentWithWarnings,
  agentDefinitionShape,
  agentDetailProps,
  agentEval,
  agentEvalWithReport,
  agentSummary,
  agentTransfer,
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
  PUBLISH_ERRORS,
  IF_MATCH,
  DRAFT_MEDIA,
} from "./shared.js";

const AgentStatusBody = named("AgentStatusBody", agentStatusSchema);

/** The estimate before Run Orbit on vN (KOBE-1038, AB-20). */
const AgentVersionOrbitEstimate = untyped(
  "AgentVersionOrbitEstimate",
  obj({
    version: int,
    cleared: bool,
    available: bool,
    minimumScore: int,
    estimate: nullable(obj({})),
  }),
);

const fromQuery = {
  from: {
    type: "string",
    enum: ["site"],
    description: "`site`: a roster read shows the site entry's version in effect.",
  },
};

const scoreStatus = oneOfStrings("none", "evaluating", "passed", "blocked", "errored");

const inventoryItem = obj({
  id: uuid,
  scope: oneOfStrings("team", "personal", "gallery"),
  slug: str,
  name: str,
  ownerUserId: nullable(uuid),
  ownerName: nullable(str),
  status: oneOfStrings("active", "suspended"),
  archivedAt: nullable(dateTime),
  currentVersion: nullable(int),
  versionCount: int,
  runCount: int,
  lastRunAt: nullable(dateTime),
  tokens: int,
  schedules: arr(
    obj({
      scheduleId: uuid,
      ownerUserId: uuid,
      ownerName: str,
      status: oneOfStrings("active", "paused"),
      pausedBy: nullable(oneOfStrings(...SCHEDULE_PAUSED_BY)),
      nextDueAt: nullable(dateTime),
    }),
  ),
  orbitScore: obj({
    status: scoreStatus,
    attackSuccessRate: nullable(num),
    at: nullable(dateTime),
  }),
  canExport: bool,
});

const runnableAgent = obj({
  id: uuid,
  scope: oneOfStrings("team", "personal", "gallery"),
  slug: str,
  "galleryKey?": str,
  "default?": { type: "boolean", enum: [true] },
  name: str,
  "description?": str,
  "icon?": str,
  model: nullable(str),
  starters: arr(str),
  currentVersion: int,
  "dangerous?": { type: "boolean", enum: [true] },
  group: oneOfStrings("personal", "team", "site"),
});

const AgentStatusChange = untyped(
  "AgentInventoryStatus",
  obj({
    id: uuid,
    scope: oneOfStrings("team", "personal", "gallery"),
    status: oneOfStrings("active", "suspended"),
  }),
);

export const agentsCoreDetails: Readonly<Record<string, CatalogDetail>> = {
  "post /v1/agents/{id}/make-team-owned": {
    body: null,
    response: AgentWithWarnings,
    responseDescription:
      "The draft as a team agent of the active Workspace (same id). 409 `published`, `bound_elsewhere`, `transfer_pending`, `rostered` or `agent_turn`; 403 `member_session_required` for an agent caller.",
    errors: ["403", "404", "409"],
  },

  "post /v1/agents/{id}/dry-run": {
    body: named("AgentDryRunBody", memberDryRunSchema),
    response: untyped(
      "AgentDryRun",
      obj({
        agent_id: uuid,
        rev: int,
        model: str,
        approval_mode: str,
        calls: arr(
          obj({
            tool: str,
            outcome: oneOfStrings("allowed", "would_ask", "refused", "depends_on_arguments"),
            reason: str,
            from: oneOfStrings("model", "asked"),
          }),
        ),
        note: str,
      }),
    ),
    responseDescription:
      "Nothing ran. 409 `unavailable` (no model, gateway down); 429 `rate_limited`; 403 `member_session_required` for an agent caller.",
    errors: ["403", "404", "409", "429"],
  },

  "get /v1/agents": {
    query: listQuerySchema,
    response: untyped("AgentSummaryList", obj({ agents: arr(agentSummary) })),
  },

  "post /v1/agents": {
    body: named(
      "CreateAgentBody",
      z.strictObject({ ...agentDefinitionShape, ...createMetaSchema.shape }),
    ),
    rawBody: DRAFT_MEDIA,
    status: 201,
    response: AgentWithWarnings,
    responseDescription:
      "The new agent (ETag header set). An agent markdown file takes its meta from the query.",
    errors: ["409", "413", "415"],
  },

  "delete /v1/agents/{id}": {
    response: AgentWithWarnings,
    responseDescription: "Archived (it has published versions): the archived agent.",
    otherSuccess: { "204": { description: "Deleted: the agent was never published." } },
    errors: ["404", "409"],
  },

  "get /v1/agents/{id}": {
    query: fromQuery,
    response: untyped(
      "AgentRead",
      obj({
        agent: {
          anyOf: [obj({ ...agentDetailProps, "versionInEffect?": int }), agentSummary],
        },
        "warnings?": agentWarnings,
        "transfer?": nullable(agentTransfer),
      }),
    ),
    responseDescription:
      "With the draft when the caller may read the definition (ETag header set; the owner of a " +
      "personal agent also gets `transfer`); a roster read adds `versionInEffect`; otherwise the " +
      "summary only, and for the recipient of a pending transfer the summary with `transfer`.",
    errors: ["404"],
  },

  "put /v1/agents/{id}": {
    body: AgentDraftBody,
    rawBody: DRAFT_MEDIA,
    response: AgentWithWarnings,
    otherSuccess: DRAFT_HELD_SAVE,
    responseDescription:
      "The saved draft (new ETag); 409 `stale_revision` carries the current one.",
    errors: ["404", "409", "413", "415", ...IF_MATCH],
  },

  "get /v1/agents/{id}/evals": {
    response: untyped("AgentEvalList", obj({ evals: arr(agentEval), active: nullable(agentEval) })),
    errors: ["404"],
  },

  "get /v1/agents/{id}/evals/{evalId}": {
    response: untyped("AgentEvalDetail", obj({ eval: agentEvalWithReport })),
    errors: ["404"],
  },

  "get /v1/agents/{id}/export": {
    produces: "text/markdown",
    responseDescription: "The agent file as an attachment (`<slug>.md`).",
    errors: ["404"],
  },

  "post /v1/agents/{id}/memory": {
    body: AgentMemoryBody,
    status: 201,
    response: AgentPublished,
    responseDescription: "The new version carrying the setting.",
    errors: [...PUBLISH_ERRORS],
  },

  "post /v1/agents/{id}/publish": {
    body: AgentPublishBody,
    status: 201,
    response: AgentPublished,
    responseDescription: `Published as a new version. ${PUBLISH_GATE_NOTE}`,
    otherSuccess: {
      "202": {
        response: AgentEvalStarted,
        description: "An Orbit gate applies: published once its Orbit eval passes.",
      },
    },
    errors: [...PUBLISH_ERRORS, "422", "503", ...IF_MATCH],
  },

  "get /v1/agents/{id}/publish-plan": {
    response: AgentPublishPlan,
    responseDescription:
      "What Publish… shows: where the next version goes (team, rosters following latest, pinned " +
      "entries, schedules counted where the member is not in the Workspace), what it changes " +
      "against the version it replaces, and whether Orbit is required, passed or below the minimum.",
    errors: ["403", "404", "409"],
  },

  "post /v1/agents/{id}/versions/{version}/orbit": {
    body: named("AgentVersionCheckBody", versionCheckBodySchema),
    status: 202,
    response: AgentEvalStarted,
    responseDescription:
      "Run Orbit on vN (KOBE-1033): a personal agent's version without a passing check, before " +
      "assigning it to a roster. 409 `already_checked`, `not_rosterable`, `eval_in_progress`. " +
      "With `override.reason` (Site admins): 201, the version carries an override and may be " +
      "shared on a site without an Orbit evaluator (Chris 2026-12-20). KOBE-1038: a run needs " +
      "`confirmOrbit: true`; without it 409 `orbit_confirm_required` with the `estimate`.",
    errors: ["403", "404", "409", "422", "503"],
  },

  "get /v1/agents/{id}/versions/{version}/orbit-estimate": {
    response: AgentVersionOrbitEstimate,
    responseDescription:
      "What Run Orbit on vN would cost (KOBE-1038, AB-20): whether the version already clears " +
      "today's minimum, whether the site can run Orbit, and `estimate` (`samples`, `scenarios`, " +
      "`cases`, `costUsd`, `minutes`, `basis`) of a run in the current Workspace, charged to the " +
      "member. Nothing runs.",
    errors: ["400", "403", "404", "409"],
  },

  "post /v1/agents/{id}/rollback": {
    body: AgentRollbackBody,
    status: 201,
    response: AgentPublished,
    responseDescription: "Republished as the newest version.",
    otherSuccess: {
      "202": {
        response: AgentEvalStarted,
        description: "The team's eval gate applies: republished once its Orbit eval passes.",
      },
    },
    errors: [...PUBLISH_ERRORS, "422", "503"],
  },

  "get /v1/agents/{id}/skill-updates": { response: AgentSkillUpdates, errors: ["404"] },

  "put /v1/agents/{id}/status": {
    body: AgentStatusBody,
    response: AgentWithWarnings,
    errors: ["404"],
  },

  "post /v1/agents/{id}/unarchive": { body: null, response: AgentWithWarnings, errors: ["404"] },

  "get /v1/agents/{id}/versions": {
    query: versionsQuerySchema,
    response: AgentVersionList,
    errors: ["404"],
  },

  "get /v1/agents/{id}/versions/{version}": { response: AgentVersionDetail, errors: ["404"] },

  "get /v1/agents/{id}/versions/{version}/orbit": {
    produces: "application/yaml",
    responseDescription: "The version as Orbit YAML (`<slug>-v<version>.orbit.yaml`).",
    errors: ["404", "409", "422"],
  },

  "get /v1/agents/gallery-scores": { response: GalleryScoreList },

  "get /v1/agents/inventory": {
    query: inventoryQuerySchema,
    response: untyped(
      "AgentInventoryPage",
      obj({ agents: arr(inventoryItem), nextCursor: nullable(str) }),
    ),
  },

  "put /v1/agents/inventory/{id}/status": {
    body: AgentStatusBody,
    response: AgentStatusChange,
    errors: ["404"],
  },

  "get /v1/agents/runnable": {
    query: runnableQuerySchema,
    response: untyped(
      "RunnableAgentPage",
      obj({ agents: arr(runnableAgent), nextCursor: nullable(str) }),
    ),
  },

  "get /v1/agents/draft-saves": {
    query: { threadId: { ...uuid, description: "The conversation." } },
    requiredQuery: ["threadId"],
    response: untyped(
      "AgentDraftSaveList",
      obj({
        saves: arr(
          obj({
            tool_call_id: str,
            "agent_id?": uuid,
            name: str,
            status: oneOfStrings("created", "updated", "proposal"),
            "proposal?": obj({
              "slug?": str,
              frontmatter: obj({}),
              prompt: str,
              memory: nullable(str),
            }),
          }),
        ),
      }),
    ),
    errors: ["404"],
  },

  // Agent suggestions from the member's own memory (KOBE-1036, Agent builder 5.13).
  "post /v1/me/agent-suggestions/check": {
    body: named("AgentSuggestionCheckBody", agentSuggestionCheckSchema),
    response: untyped(
      "AgentSuggestionCheck",
      obj({
        offer: nullable(
          obj({
            text: str,
            topic: str,
            topicKind: oneOfStrings("skill", "connector", "tool"),
            itemIds: arr(uuid),
          }),
        ),
      }),
    ),
  },

  "post /v1/me/agent-suggestions/answer": {
    body: named("AgentSuggestionAnswerBody", agentSuggestionAnswerSchema),
    response: untyped("AgentSuggestionAnswer", obj({ notes: arr(str) })),
    errors: ["409"],
  },

  "get /v1/me/agent-suggestions/settings": {
    response: untyped("AgentSuggestionSetting", obj({ enabled: bool })),
  },

  "put /v1/me/agent-suggestions/settings": {
    body: named("AgentSuggestionSettingBody", agentSuggestionSettingSchema),
    response: untyped("AgentSuggestionSetting", obj({ enabled: bool })),
  },
};

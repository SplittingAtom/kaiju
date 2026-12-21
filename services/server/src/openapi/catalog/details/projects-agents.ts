import { z } from "zod";
import { connectorExposure, SCHEDULE_PAUSED_BY } from "@kaiju/db";
import {
  addProjectMemberRequestSchema,
  createProjectRequestSchema,
  importProjectFileRequestSchema,
  listProjectsQuerySchema,
  projectFileSchema,
  projectFilesResponseSchema,
  projectListResponseSchema,
  projectMemberSchema,
  projectMembersResponseSchema,
  projectSchema,
  transferOwnerRequestSchema,
  transferOwnerResponseSchema,
  updateProjectMemberRequestSchema,
  updateProjectRequestSchema,
  gitConversionAbandonedSchema,
  gitConversionAnswerSchema,
  repoCommitInfoSchema,
  gitConversionStartBodySchema,
  gitConversionStartedSchema,
  gitRepoAnswerSchema,
  gitRepoDetachedSchema,
  gitRepoRelinkBodySchema,
  galleryMetricsResponseSchema,
  agentMemorySettingSchema,
} from "@kaiju/protocol";
import { inventoryQuerySchema } from "../../../agents/inventory.js";
import { runnableQuerySchema } from "../../../agents/runnable.js";
import {
  agentMemoryBodySchema,
  agentStatusSchema,
  createMetaSchema,
  listQuerySchema,
  publishBodySchema,
  rollbackSchema,
  versionCheckBodySchema,
  versionsQuerySchema,
} from "../../../agents/schemas.js";
import { bodySchema as galleryEvalBodySchema } from "../../../routes/site-gallery.js";
import {
  agentSuggestionAnswerSchema,
  agentSuggestionCheckSchema,
  agentSuggestionSettingSchema,
} from "../../../routes/me-agent-suggestions.js";
import {
  scenarioCreateSchema,
  scenarioEstimateSchema,
  scenarioFromThreadSchema,
  scenarioRunSchema,
  scenarioUpdateSchema,
} from "../../../agents/scenarios/routes.js";
import { memberDryRunSchema } from "../../../routes/agents/dry-run.js";
import { teamModelResponseSchema } from "../../models.js";
import { jsonSchemaOf, named, untyped, type CatalogDetail } from "../build.js";
import { arr, bool, dateTime, int, nullable, num, obj, oneOfStrings, str, uuid } from "../json.js";
import {
  AgentEvalStarted,
  AgentPublished,
  AgentSkillUpdates,
  AgentVersionDetail,
  AgentVersionList,
  AgentWithWarnings,
  agentDefinitionShape,
  agentDetail,
  agentDetailProps,
  agentEval,
  agentEvalWithReport,
  agentFrontmatter,
  agentSummary,
  agentSummaryProps,
  agentTransfer,
  agentWarnings,
  GalleryScoreList,
} from "./agent-shapes.js";

/**
 * Request and response schemas of the Projects, Agents and Site: gallery catalog areas
 * (KOBE-771). Projects come from the `@kaiju/protocol` contracts (`projects.ts`,
 * `project-commits.ts`); agent bodies from `agents/schemas.ts` and the agent-file frontmatter
 * schema; agent answers are built by `agents/http.ts` without a schema (`agent-shapes.ts`).
 */

// ------------------------------------------------------------------------------------ Projects

const Project = named("Project", projectSchema);
const ProjectFile = named("ProjectFile", projectFileSchema);
const ProjectMember = named("ProjectMember", projectMemberSchema);

const Conversion = named("GitConversionStarted", gitConversionStartedSchema);
const conversionRefusals =
  "A refused start names its reason (`code`, `message`, and `path`/`paths`, `seq`, `checkouts`, `limit_bytes`/`size_bytes` where they apply): 409 `already_repo`, `conversion_in_progress`, `archived`, `legal_hold`, `unsaved_checkouts`, `connection_read_only`; 403 `git_disabled`, `host_not_allowed`, `existing_repository_admin_only` (only Workspace admins choose an existing repository); 404 `connection_not_found`; 422 `cannot_create_repositories`, `internal_not_offered`, `invalid_repository_name`, `file_rejected_by_host`, `file_too_large`, `project_too_large`, `too_large_to_mirror` (the current files are more than a Repo's mirror can hold); 503 `git_unavailable`.";

export const projectsDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/projects/{id}/repo-conversion": {
    response: named("GitConversionAnswer", gitConversionAnswerSchema),
    errors: ["404"],
  },
  "post /v1/projects/{id}/repo-conversion": {
    body: named("GitConversionStartBody", gitConversionStartBodySchema),
    status: 202,
    response: Conversion,
    responseDescription: `The attempt, running. ${conversionRefusals}`,
    errors: ["403", "404", "409", "413", "422", "429", "503"],
  },
  "post /v1/projects/{id}/repo-conversion/retry": {
    body: null,
    status: 202,
    response: Conversion,
    responseDescription:
      "The failed attempt, running again from its step. 409 `conversion_running` (not failed) or `legal_hold`; 404 `conversion_not_found`.",
    errors: ["403", "404", "409", "429"],
  },
  "get /v1/projects/{id}/repo-status": {
    response: named("RepoCommitInfo", repoCommitInfoSchema),
    errors: ["404"],
  },
  "post /v1/projects/{id}/repo-conversion/abandon": {
    body: null,
    response: named("GitConversionAbandoned", gitConversionAbandonedSchema),
    responseDescription:
      "The ended attempt and the repository left on the host, if the host created one for it. 409 `conversion_running`; 404 `conversion_not_found`.",
    errors: ["403", "404", "409"],
  },
  "get /v1/projects/{id}/repo": {
    response: named("GitRepoAnswer", gitRepoAnswerSchema),
    errors: ["404"],
  },
  "post /v1/projects/{id}/repo/refresh": {
    body: null,
    status: 202,
    response: named("GitRepoAnswer", gitRepoAnswerSchema),
    responseDescription:
      "The Repo as mirrored now; the refresh runs in the background. 409 `connection_removed`; 404 `not_a_repo`.",
    errors: ["404", "409", "429"],
  },
  "post /v1/projects/{id}/repo/relink": {
    body: named("GitRepoRelinkBody", gitRepoRelinkBodySchema),
    response: named("GitRepoAnswer", gitRepoAnswerSchema),
    responseDescription:
      "The Repo, linked; its mirror refreshes at once. 403 `forbidden` (Workspace admins only), `host_not_allowed`; 404 `not_a_repo`, `connection_not_found`, `repository_not_found`; 409 `connection_off`, `repository_in_use`; 422 `repository_public`; 502 `credential_rejected`, `host_rate_limited`, `host_unreachable`; 503 `git_unavailable`.",
    errors: ["403", "404", "409", "413", "422", "429", "502", "503"],
  },
  "post /v1/projects/{id}/repo/detach": {
    body: null,
    response: named("GitRepoDetached", gitRepoDetachedSchema),
    responseDescription:
      "The project and the commit of the mirrored files. 403 `forbidden` (Workspace admins only); 404 `not_a_repo`.",
    errors: ["403", "404", "429"],
  },
  "get /v1/projects": {
    query: listProjectsQuerySchema,
    response: named("ProjectList", projectListResponseSchema),
  },
  "post /v1/projects": {
    body: named("CreateProjectBody", createProjectRequestSchema),
    status: 201,
    response: Project,
    responseDescription: "The new project; the caller is its owner.",
    errors: ["409", "422"],
  },
  "delete /v1/projects/{id}": { status: 204, errors: ["404", "409"] },
  "get /v1/projects/{id}": { response: Project, errors: ["404"] },
  "patch /v1/projects/{id}": {
    body: named("UpdateProjectBody", updateProjectRequestSchema),
    response: Project,
    errors: ["404", "409", "422"],
  },
  "get /v1/projects/{id}/files": {
    response: named("ProjectFileList", projectFilesResponseSchema),
    errors: ["404"],
  },
  "post /v1/projects/{id}/files": {
    body: null,
    multipart: {
      path: { type: "string", description: "Folder inside the project; absent or empty = root." },
      file: { type: "string", format: "binary", description: "The file (one part, after `path`)." },
    },
    status: 201,
    response: ProjectFile,
    responseDescription: "The stored file.",
    errors: ["404", "409", "411", "413", "415", "422", "503", "507"],
  },
  "delete /v1/projects/{id}/files/{file_id}": {
    status: 204,
    responseDescription: "Removed (the previous commit keeps the object). 409 under a legal hold.",
    errors: ["404", "409"],
  },
  "post /v1/projects/{id}/files/import": {
    body: named("ImportProjectFileBody", importProjectFileRequestSchema),
    status: 201,
    response: ProjectFile,
    responseDescription: "The copied file.",
    errors: ["404", "409", "413", "422", "503", "507"],
  },
  "get /v1/projects/{id}/members": {
    response: named("ProjectMemberList", projectMembersResponseSchema),
    errors: ["404"],
  },
  "post /v1/projects/{id}/members": {
    body: named("AddProjectMemberBody", addProjectMemberRequestSchema),
    status: 201,
    response: ProjectMember,
    errors: ["404", "409", "422"],
  },
  "delete /v1/projects/{id}/members/{user_id}": {
    status: 204,
    responseDescription: "Removed: the member is an implicit reader again.",
    errors: ["404", "409"],
  },
  "patch /v1/projects/{id}/members/{user_id}": {
    body: named("UpdateProjectMemberBody", updateProjectMemberRequestSchema),
    response: ProjectMember,
    errors: ["404", "409", "422"],
  },
  "post /v1/projects/{id}/owner": {
    body: named("TransferProjectOwnerBody", transferOwnerRequestSchema),
    response: named("TransferProjectOwnerResult", transferOwnerResponseSchema),
    errors: ["404", "409", "422"],
  },
  "get /v1/projects/no-owner": {
    query: {
      include_archived: { type: "string", enum: ["true", "false"], description: "Default false." },
    },
    response: named("ProjectList", projectListResponseSchema),
  },
};

// -------------------------------------------------------------------------------------- Agents

const AgentDraftBody = named(
  "AgentDraftBody",
  // KOBE-1030: `memory` sets the draft's memory setting (null: as the current version).
  z.strictObject({
    ...agentDefinitionShape,
    memory: agentMemorySettingSchema.nullable().optional(),
  }),
);
const AgentStatusBody = named("AgentStatusBody", agentStatusSchema);
const AgentMemoryBody = named("AgentMemoryBody", agentMemoryBodySchema);
const AgentRollbackBody = named("AgentRollbackBody", rollbackSchema);
const AgentPublishBody = named("AgentPublishBody", publishBodySchema);
/** Publish… (KOBE-1033, Agent builder 5.9): reach, change summary and the Orbit decision. */
const AgentPublishPlan = untyped(
  "AgentPublishPlan",
  obj({
    nextVersion: int,
    replaces: nullable(int),
    draftRevision: int,
    reach: obj({}),
    changes: obj({}),
    orbit: obj({}),
    canOverride: bool,
  }),
);
const PUBLISH_GATE_NOTE =
  "KOBE-1033: a version that widens power or reaches a team or the site needs a fresh Orbit run " +
  "at or above the Site minimum (202 starts it; 422 `orbit_below_minimum` lists the failing " +
  "cases of a fresh result below it). Body: `override.reason` (Site admins: publish anyway), " +
  "`rerun`, `orbitTeamId` (gallery: the Workspace to run Orbit in). 403 " +
  "`member_session_required` for an agent caller. KOBE-1038 (AB-20): a request that would start " +
  "an Orbit run needs `confirmOrbit: true` (the member saw the estimate in Publish…'s " +
  "`orbit.estimate`); without it 409 `orbit_confirm_required` with `estimate`, and 409 " +
  "`budget_exhausted` / `budget_would_exceed` when the member's budget here refuses it.";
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

// Agent builder (KOBE-1030, AGB-1): draft revisions, held changes, Undo and the live stream.
const agentDraftRevision = obj({
  rev: int,
  author: obj({ kind: oneOfStrings("member", "agent"), userId: uuid, name: nullable(str) }),
  runId: nullable(uuid),
  summary: str,
  fields: arr(str),
  at: dateTime,
  restoredFrom: nullable(int),
  squashed: int,
});
const agentDraftHeld = obj({
  field: str,
  kind: oneOfStrings("queued", "widening"),
  value: {},
  removed: bool,
  author: obj({ userId: uuid, name: nullable(str) }),
  runId: nullable(uuid),
  classification: nullable(
    obj({ direction: str, added: arr(str), removed: arr(str), "granted?": arr(str) }),
  ),
  at: dateTime,
});
const AgentDraftRevisions = untyped(
  "AgentDraftRevisions",
  obj({
    agent: agentDetail,
    agentTurn: bool,
    revisions: arr(agentDraftRevision),
    held: arr(agentDraftHeld),
  }),
);
const AgentDraftRevisionState = untyped(
  "AgentDraftRevisionState",
  obj({ rev: int, frontmatter: agentFrontmatter, prompt: str, memory: nullable(str) }),
);
const AgentDraftRestored = untyped(
  "AgentDraftRestored",
  obj({ restoredFrom: int, agent: agentDetail }),
);
const AgentDraftDecided = untyped("AgentDraftDecided", obj({ agent: agentDetail }));
const AgentDraftHeldSave = untyped(
  "AgentDraftHeldSave",
  obj({ agent: agentDetail, held: arr(str), agentTurn: bool }),
);
const DRAFT_HELD_SAVE = {
  "202": {
    response: AgentDraftHeldSave,
    description: "An agent turn holds the draft: the changed fields are held and applied after it.",
  },
} as const;

/** The Agent builder's draft routes, the same under `/v1/agents` and the gallery console. */
function agentDraftDetails(prefix: string, team: boolean): Record<string, CatalogDetail> {
  return {
    [`get ${prefix}/{id}/draft/revisions`]: {
      response: AgentDraftRevisions,
      responseDescription:
        "The kept revisions, newest first (the last 100; older ones squashed), and the held changes.",
      errors: ["404"],
    },
    [`get ${prefix}/{id}/draft/revisions/{rev}`]: {
      response: AgentDraftRevisionState,
      responseDescription: "The draft as that revision holds it.",
      errors: ["404"],
    },
    [`post ${prefix}/{id}/draft/revisions/{rev}/restore`]: {
      body: null,
      response: AgentDraftRestored,
      responseDescription: "Under `If-Match`; a new member revision with that revision's state.",
      errors: ["403", "404", "409", "428"],
    },
    [`post ${prefix}/{id}/draft/undo`]: {
      body: null,
      response: AgentDraftRestored,
      responseDescription:
        "Under `If-Match`; back one step. 409 `nothing_to_undo`, `agent_turn` or `stale_revision` (with the current draft).",
      errors: ["403", "404", "409", "428"],
    },
    [`post ${prefix}/{id}/draft/held/{setting}/confirm`]: {
      body: null,
      response: AgentDraftDecided,
      responseDescription:
        "Applied as a member revision. 403 `member_session_required` for an agent caller, `admin_required` on a Dangerous agent.",
      errors: ["400", "403", "404", "409"],
    },
    [`post ${prefix}/{id}/draft/held/{setting}/dismiss`]: {
      body: null,
      response: AgentDraftDecided,
      responseDescription: "The pending change dropped; the draft unchanged.",
      errors: ["403", "404"],
    },
    [`get ${prefix}/{id}/draft/changes`]: {
      ...(team ? { query: { team: uuid }, requiredQuery: ["team"] } : {}),
      produces: "text/event-stream",
      responseDescription:
        "`agent_draft.state`, then `agent_draft.changed` on each new revision, held change or agent turn; `gone: true` ends it.",
      errors: team ? ["400", "404", "409", "429"] : ["404", "429"],
    },
  };
}

const PUBLISH_ERRORS = ["404", "409", "429"] as const;
/**
 * Draft saves and publishes need `If-Match` with the agent's ETag (428 without; a stale publish
 * is 412, a stale draft save 409 `stale_revision` with the current draft, KOBE-1030).
 */
const IF_MATCH = ["412", "428"] as const;
const DRAFT_MEDIA = ["text/markdown", "text/x-markdown", "text/plain"];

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

// KOBE-1032: test scenarios and scenario runs.
const agentScenario = obj({
  id: uuid,
  title: str,
  prompt: str,
  expected: nullable(str),
  position: int,
  createdBy: uuid,
  createdAt: dateTime,
  updatedBy: uuid,
  updatedAt: dateTime,
});
const AgentScenario = untyped(
  "AgentScenarioAnswer",
  obj({ scenario: agentScenario, revision: int }),
);
const scenarioEstimate = obj({
  executions: int,
  costUsd: nullable(num),
  minutes: int,
  basis: oneOfStrings("team_history", "own_history", "suite_size"),
});
const scenarioRun = obj({
  id: uuid,
  requestedBy: uuid,
  draftRevision: nullable(int),
  compareVersion: nullable(int),
  status: oneOfStrings("queued", "running", "completed", "failed", "cancelled", "budget_stopped"),
  scenarios: arr(obj({ id: uuid, title: str, prompt: str, expected: nullable(str) })),
  estimate: scenarioEstimate,
  models: obj({}),
  judgeModel: nullable(obj({})),
  progress: obj({ done: int, total: int }),
  totals: nullable(obj({})),
  failure: nullable(obj({ code: str, message: str })),
  startedAt: dateTime,
  finishedAt: nullable(dateTime),
});
const scenarioResult = obj({
  scenarioId: uuid,
  side: oneOfStrings("draft", "version"),
  state: str,
  threadId: nullable(uuid),
  tested: nullable(int),
  outcome: nullable(str),
  reply: nullable(str),
  toolCalls: arr(obj({ tool: str, outcome: oneOfStrings("allowed", "denied", "skipped") })),
  verdict: nullable(oneOfStrings("pass", "fail")),
  verdictReason: nullable(str),
  tokensIn: nullable(int),
  tokensOut: nullable(int),
  costUsd: nullable(num),
  judgeCostUsd: nullable(num),
  startedAt: nullable(dateTime),
  finishedAt: nullable(dateTime),
});

const scenarioDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/agents/{id}/scenarios": {
    response: untyped(
      "AgentScenarioList",
      obj({ scenarios: arr(agentScenario), max: int, canEdit: bool }),
    ),
    errors: ["403", "404"],
  },
  "post /v1/agents/{id}/scenarios": {
    body: named("AgentScenarioCreate", scenarioCreateSchema),
    status: 201,
    response: AgentScenario,
    responseDescription:
      "The new scenario and the draft's new revision (a scenario change is a draft revision). 409 `scenario_limit`, `agent_turn` or `agent_archived`.",
    errors: ["403", "404", "409"],
  },
  "put /v1/agents/{id}/scenarios/{sid}": {
    body: named("AgentScenarioUpdate", scenarioUpdateSchema),
    response: AgentScenario,
    errors: ["403", "404"],
  },
  "delete /v1/agents/{id}/scenarios/{sid}": { status: 204, errors: ["403", "404"] },
  "post /v1/agents/{id}/scenarios/from-thread": {
    body: named("AgentScenarioFromThread", scenarioFromThreadSchema),
    response: untyped(
      "AgentScenarioProposal",
      obj({ scenario: obj({ title: str, prompt: str, expected: nullable(str) }) }),
    ),
    errors: ["403", "404"],
  },
  "post /v1/agents/{id}/scenarios/estimate": {
    body: named("AgentScenarioEstimateBody", scenarioEstimateSchema),
    response: untyped(
      "AgentScenarioEstimate",
      obj({
        estimate: scenarioEstimate,
        revision: int,
        compareVersion: nullable(int),
        blocked: nullable(obj({ code: str, message: str })),
      }),
    ),
    errors: ["403", "404", "409", "422"],
  },
  "post /v1/agents/{id}/scenarios/runs": {
    body: named("AgentScenarioRunBody", scenarioRunSchema),
    status: 202,
    response: untyped(
      "AgentScenarioRunStarted",
      obj({ scenarioRunId: uuid, estimate: scenarioEstimate }),
    ),
    responseDescription:
      "Started. 400 `estimate_required`; 409 `estimate_stale`, `too_many_scenario_runs`, a budget code or `no_model`.",
    errors: ["403", "404", "409", "422"],
  },
  "get /v1/agents/{id}/scenarios/runs": {
    response: untyped("AgentScenarioRunList", obj({ runs: arr(scenarioRun) })),
    errors: ["403", "404"],
  },
  "get /v1/agents/{id}/scenarios/runs/{runId}": {
    response: untyped(
      "AgentScenarioRunDetail",
      obj({
        run: scenarioRun,
        results: arr(scenarioResult),
        draft: obj({ currentRevision: int, changedSince: bool }),
      }),
    ),
    errors: ["403", "404"],
  },
  "post /v1/agents/{id}/scenarios/runs/{runId}/cancel": {
    body: null,
    response: untyped("AgentScenarioRunCancelled", obj({ cancelled: bool })),
    errors: ["403", "404", "409"],
  },
};

export const agentsDetails: Readonly<Record<string, CatalogDetail>> = {
  ...scenarioDetails,
  ...agentDraftDetails("/v1/agents", true),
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

export const siteGalleryDetails: Readonly<Record<string, CatalogDetail>> = {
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

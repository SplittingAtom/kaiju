import { UI_RESOURCE_PLACEMENTS } from "@kaiju/db";
import {
  artifactDetailSchema,
  contextStartersRequestSchema,
  contextStartersResponseSchema,
  artifactListResponseSchema,
  createScheduleBodySchema,
  fileEditProposalsResponseSchema,
  launchAppCardBodySchema,
  launchAppCardResponseSchema,
  learnStartRequestSchema,
  learnStartResponseSchema,
  learnStateSchema,
  listSchedulesQuerySchema,
  listSchedulesResponseSchema,
  notebookCompletionBodySchema,
  notebookCompletionResultSchema,
  notebookExecOutputsResponseSchema,
  notebookHistoryResponseSchema,
  notebookKernelResponseSchema,
  notebookRunBodySchema,
  notebookRunResponseSchema,
  notebookStartResponseSchema,
  patchScheduleBodySchema,
  scheduleResponseSchema,
  syncConflictActionBodySchema,
  threadFilesResponseSchema,
  threadSyncConflictsResponseSchema,
  workspaceFileEntrySchema,
} from "@kaiju/protocol";
import { APP_TEXT_REASONS } from "../../../apps/thread-results.js";
import { launchNewThreadBodySchema } from "../../../apps/new-thread-draft.js";
import { CONNECTOR_PROBLEMS } from "../../../connectors/thread-connectors.js";
import { toggleBodySchema } from "../../../routes/thread-connectors.js";
import { draftQuerySchema } from "../../../routes/thread-skills.js";
import {
  proposalBaseQuerySchema,
  proposalFrameQuerySchema,
} from "../../../routes/workspace-proposal-frame.js";
import { runUsageSchema } from "../../usage.js";
import { named, untyped, type CatalogDetail } from "../build.js";
import {
  agentQuestionAnswerBodySchema,
  agentQuestionViewSchema,
  elicitationAnswerSchema,
  elicitationViewSchema,
} from "@kaiju/protocol";
import { any, arr, bool, nullable, obj, oneOfStrings, str, uuid } from "../json.js";

/**
 * Request and response schemas of the conversation catalog areas (KOBE-771): Threads, Runs,
 * Artifacts, Workspace and Schedules. Bodies and answers come from the zod schemas the routes
 * validate with and the `@kaiju/protocol` contracts; `untyped(...)` marks the few answers the
 * routes build without a schema (fields read from the handler).
 */

const SyncConflictAction = named("SyncConflictActionBody", syncConflictActionBodySchema);
const SyncConflicts = named("SyncConflicts", threadSyncConflictsResponseSchema);
const LaunchAppCard = named("LaunchAppCardResponse", launchAppCardResponseSchema);

const chatConnector = obj({
  connector_id: uuid,
  name: str,
  enabled: bool,
  "builtin?": obj({
    kind: oneOfStrings("kaiju", "git"),
    admin: oneOfStrings("off", "read", "read_write"),
  }),
  problem: nullable(obj({ code: oneOfStrings(...CONNECTOR_PROBLEMS), message: str, fix: str })),
});
const ChatConnectors = untyped("ChatConnectorList", obj({ connectors: arr(chatConnector) }));
const SkillNames = untyped(
  "EffectiveSkillList",
  obj({
    skills: arr(obj({ name: str })),
    // KOBE-1019 (MS-8): connector skills left out because their connector is not usable here.
    unavailable: arr(
      obj({ name: str, reason: oneOfStrings("connector_unusable"), connector: str }),
    ),
  }),
);

const appResultView = obj({
  result_ref: uuid,
  run_id: nullable(uuid),
  user_entry_id: nullable(str),
  tool_call_id: nullable(str),
  entry_id: nullable(str),
  connector_id: uuid,
  connector_name: str,
  tool: str,
  app_id: str,
  template_sha256: str,
  view: oneOfStrings("app", "text"),
  queued: bool,
  "reason?": oneOfStrings(...APP_TEXT_REASONS),
  "app?": obj({ title: str, placement: oneOfStrings(...UI_RESOURCE_PLACEMENTS) }),
});

const teamQuery = {
  team: {
    type: "string",
    format: "uuid",
    description: "The team the page believes is active (a download link cannot send X-Kaiju-Team).",
  },
};

export const threadsDetails: Readonly<Record<string, CatalogDetail>> = {
  "post /v1/agent-questions/{id}": {
    body: named("AgentQuestionAnswerBody", agentQuestionAnswerBodySchema),
    response: named("AgentQuestion", agentQuestionViewSchema),
    errors: ["400", "404", "409"],
  },
  "post /v1/elicitations/{id}": {
    body: named("ElicitationAnswerBody", elicitationAnswerSchema),
    response: named("Elicitation", elicitationViewSchema),
    errors: ["400", "404", "409"],
  },
  "post /v1/context-starters": {
    body: named("ContextStartersBody", contextStartersRequestSchema),
    response: named("ContextStarters", contextStartersResponseSchema),
    errors: ["403", "404", "429"],
  },
  "post /v1/threads/{id}/app-cards": {
    body: named("LaunchAppCardBody", launchAppCardBodySchema),
    status: 201,
    response: LaunchAppCard,
    responseDescription: "The card, inserted at the leaf, or queued while a run is active.",
    errors: ["404", "409", "413", "429", "502"],
  },
  "delete /v1/threads/{id}/app-cards/{ref}": { status: 204, errors: ["404"] },
  "get /v1/threads/{id}/app-results": {
    response: untyped("AppResultViews", obj({ results: arr(appResultView), truncated: bool })),
    errors: ["404"],
  },
  "get /v1/threads/{id}/app-results/{ref}": {
    response: untyped("StoredAppResult", obj({ input: nullable(any), result: any })),
    responseDescription:
      "The stored result and the input the upstream ran (null before it was kept).",
    errors: ["404", "409", "503"],
  },
  "get /v1/threads/{id}/connectors": { response: ChatConnectors, errors: ["404"] },
  "put /v1/threads/{id}/connectors/{connectorId}": {
    body: named("ThreadConnectorToggleBody", toggleBodySchema),
    response: untyped("ThreadConnectorToggle", obj({ connector: chatConnector })),
    errors: ["404", "409"],
  },
  "get /v1/threads/{id}/export": {
    query: teamQuery,
    produces: "text/markdown",
    responseDescription: "The conversation as a Markdown attachment.",
    errors: ["404", "409", "429"],
  },
  "get /v1/threads/{id}/file-edit-proposals": {
    response: named("FileEditProposals", fileEditProposalsResponseSchema),
    errors: ["404"],
  },
  "get /v1/threads/{id}/files": {
    response: named("ThreadFiles", threadFilesResponseSchema),
    errors: ["404"],
  },
  "get /v1/threads/{id}/learn": {
    query: { estimate: { type: "string", enum: ["1"], description: "`1` adds token estimates." } },
    response: named("LearnState", learnStateSchema),
    errors: ["404"],
  },
  "post /v1/threads/{id}/learn": {
    body: named("LearnStartBody", learnStartRequestSchema),
    status: 202,
    response: named("LearnStartResponse", learnStartResponseSchema),
    responseDescription: "The pass started; a refusal answers with its code and status.",
    errors: ["402", "404", "409", "429"],
  },
  "post /v1/threads/{id}/notebook/complete": {
    body: named("NotebookCompletionBody", notebookCompletionBodySchema),
    response: named("NotebookCompletionResult", notebookCompletionResultSchema),
    responseDescription:
      "The code editor's kernel completion (KOBE-808). `op: complete`: the matches at `cursor` " +
      "(code points into `code`) and the span they replace; `op: doc`: the signature and " +
      "docstring of a dotted name. Both come from a static resolver in the sandbox that reads " +
      "namespace, module, class and instance dicts only (no calls, properties, descriptors or " +
      "object hooks, never a repr), bounded by caps and a time budget; neither counts as " +
      "sandbox activity. It " +
      "never wakes the sandbox or starts a kernel, and never waits for running code: `asleep`, " +
      "`no_kernel`, `busy`, `unsupported` (an older sandbox agent) and `unavailable` (no answer " +
      "within about a second) are answers too. Nothing is stored. Matches and docs are " +
      "untrusted: show them as plain text.",
    errors: ["404", "409", "429", "503"],
  },
  "get /v1/threads/{id}/notebook/executions": {
    query: {
      path: { type: "string", description: "The `.py` file, relative to `/workspace`." },
    },
    requiredQuery: ["path"],
    response: named("NotebookHistoryResponse", notebookHistoryResponseSchema),
    responseDescription: "The file's last 50 executions, newest first, without outputs.",
    errors: ["400", "403", "404"],
  },
  "get /v1/threads/{id}/notebook/executions/{execId}/outputs": {
    response: named("NotebookExecOutputsResponse", notebookExecOutputsResponseSchema),
    errors: ["400", "403", "404"],
  },
  "post /v1/threads/{id}/notebook/interrupt": {
    body: null,
    response: named("NotebookKernelResponse", notebookKernelResponseSchema),
    errors: ["404", "409", "503"],
  },
  "post /v1/threads/{id}/notebook/restart": {
    body: null,
    response: named("NotebookKernelResponse", notebookKernelResponseSchema),
    errors: ["404", "409", "503"],
  },
  "post /v1/threads/{id}/notebook/run": {
    body: named("NotebookRunBody", notebookRunBodySchema),
    status: 202,
    response: named("NotebookRunResponse", notebookRunResponseSchema),
    responseDescription: "Accepted; follow `GET /v1/runs/{run_id}/events`.",
    errors: ["404", "409", "429", "503"],
  },
  "post /v1/threads/{id}/notebook/start": {
    body: null,
    response: named("NotebookStartResponse", notebookStartResponseSchema),
    responseDescription: "The kernel is up (`idle` or `busy`).",
    otherSuccess: {
      "202": {
        response: named("NotebookStartResponse", notebookStartResponseSchema),
        description: "`waking`: the sandbox is waking; ask again after `retry_after_ms`.",
      },
    },
    errors: ["404", "409", "503"],
  },
  "post /v1/threads/{id}/purge": { body: null, status: 204, errors: ["404", "409"] },
  "get /v1/threads/{id}/skills": { response: SkillNames, errors: ["404"] },
  "get /v1/threads/{id}/sync-conflicts": { response: SyncConflicts, errors: ["404"] },
  "post /v1/threads/{id}/sync-conflicts/{conflictId}": {
    body: SyncConflictAction,
    status: 204,
    errors: ["404"],
  },
  "post /v1/threads/app-cards": {
    body: named("LaunchNewThreadAppCardBody", launchNewThreadBodySchema),
    status: 201,
    response: LaunchAppCard,
    errors: ["404", "409", "413", "429", "502"],
  },
  "get /v1/threads/connectors": { response: ChatConnectors },
  "get /v1/threads/export": {
    query: teamQuery,
    produces: "application/zip",
    responseDescription: "All of the member's conversations as a zip attachment.",
    errors: ["409", "429"],
  },
  "get /v1/threads/skills": { query: draftQuerySchema, response: SkillNames, errors: ["404"] },
};

export const runsDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/runs/{id}/usage": {
    response: named("RunUsage", runUsageSchema),
    errors: ["404"],
  },
  "get /v1/runs/{runId}/events": {
    query: {
      starting_after: {
        type: "string",
        description: "Resume after this event seq (or send the `Last-Event-ID` header).",
      },
    },
    produces: "text/event-stream",
    responseDescription:
      "Kaiju Event Stream (types in `@kaiju/protocol` `events.ts`); 204 when the run has ended " +
      "and nothing is left to send.",
    errors: ["404"],
  },
};

export const artifactsDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/artifacts": {
    query: { thread_id: { type: "string", format: "uuid" } },
    requiredQuery: ["thread_id"],
    response: named("ArtifactList", artifactListResponseSchema),
    errors: ["404"],
  },
  "get /v1/artifacts/{id}": {
    response: named("ArtifactDetail", artifactDetailSchema),
    errors: ["404"],
  },
  "get /v1/artifacts/{id}/versions/{n}/content": {
    produces: "text/plain",
    responseDescription: "The version's content as an attachment.",
    errors: ["404"],
  },
  "post /v1/artifacts/{id}/versions/{n}/edit-as-file": {
    body: null,
    status: 201,
    response: named("WorkspaceFileEntry", workspaceFileEntrySchema),
    responseDescription: "The new file in the member's workspace.",
    errors: ["404", "409", "503"],
  },
  "get /v1/artifacts/{id}/versions/{n}/frame": {
    query: teamQuery,
    produces: "text/html",
    responseDescription: "The sandboxed HTML document for the artifact panel's iframe.",
    errors: ["404", "409"],
  },
};

export const workspaceDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/workspace/proposal-frame": {
    query: proposalFrameQuerySchema,
    produces: "text/html",
    responseDescription:
      "The sandboxed HTML document of the proposal (or its base version) for the review's iframe.",
    errors: ["404", "409", "413", "503"],
  },
  "get /v1/workspace/proposal-base": {
    query: proposalBaseQuerySchema,
    produces: "application/octet-stream",
    responseDescription: "The bytes the proposal was based on (attachment).",
    errors: ["404", "413", "503"],
  },
  "get /v1/workspace/sync-conflicts": { response: SyncConflicts },
  "post /v1/workspace/sync-conflicts/{conflictId}": {
    body: SyncConflictAction,
    status: 204,
    errors: ["404"],
  },
};

const Schedule = named("Schedule", scheduleResponseSchema);
// Refusals specific to schedules use `ScheduleError` (`@kaiju/protocol` schedules.ts), as `Error`.
const SCHEDULE_ERRORS = ["409", "422"] as const;

const expectedActive = (value: "true" | "false", what: string) => ({
  expectedActive: {
    type: "string",
    enum: [value],
    description: `Refuse with 409 when the schedule is no longer ${what} (an approval's guard).`,
  },
});

export const schedulesDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/schedules": {
    query: listSchedulesQuerySchema,
    response: named("ScheduleList", listSchedulesResponseSchema),
  },
  "post /v1/schedules": {
    body: named("CreateScheduleBody", createScheduleBodySchema),
    status: 201,
    response: Schedule,
    errors: [...SCHEDULE_ERRORS, "429"],
  },
  "delete /v1/schedules/{id}": { status: 204, errors: ["404"] },
  "get /v1/schedules/{id}": { response: Schedule, errors: ["404"] },
  "patch /v1/schedules/{id}": {
    body: named("PatchScheduleBody", patchScheduleBodySchema),
    response: Schedule,
    errors: ["404", ...SCHEDULE_ERRORS],
  },
  "post /v1/schedules/{id}/pause": {
    body: null,
    query: expectedActive("true", "active"),
    response: Schedule,
    errors: ["404", "409"],
  },
  "post /v1/schedules/{id}/resume": {
    body: null,
    query: expectedActive("false", "paused"),
    response: Schedule,
    errors: ["404", ...SCHEDULE_ERRORS],
  },
};

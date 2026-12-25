import {
  MEMORY_CANDIDATE_OPERATIONS,
  MEMORY_CANDIDATE_SOURCES,
  SEMANTIC_MEMORY_SCOPES,
} from "@kaiju/protocol";
import { z } from "zod";
import { LEARN_UNAVAILABLE_REASONS } from "../../../../memory/learning-model.js";
import { proposeSchema } from "../../../../memory/proposals/propose.js";
import { candidateIdsSchema, saveCandidateSchema } from "../../../../memory/review/decide.js";
import { notesAddSchema, notesPreviewSchema } from "../../../../memory/review/project-notes.js";
import {
  sitePutSchema,
  siteMemoryWireSchema,
  workspaceMemoryWireSchema,
  workspacePutSchema,
} from "../../../../memory/settings-wire.js";
import { suggestSchema } from "../../../../memory/suggestions/suggest.js";
import { workspaceItemsQuery } from "../../../../routes/memory-quality.js";
import { threadQuery } from "../../../../routes/memory-review.js";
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
  refTo,
  str,
  uuid,
} from "../../json.js";
import {
  type JsonSchema,
  itemDetail,
  kind,
  evidence,
  related,
  Proposed,
  notesPreviewFields,
  notesAddedFields,
  ItemSignals,
  QueueHealth,
  passSignals,
} from "./shared.js";

const constBool = (value: boolean): JsonSchema => ({ type: "boolean", const: value });

const SettingsLevel = named(
  "MemorySettingsLevel",
  z.union([workspaceMemoryWireSchema, siteMemoryWireSchema]),
);

const effectiveSettings = obj({
  memory_enabled: bool,
  project_memory_enabled: bool,
  memories_enabled: bool,
  scopes: obj(Object.fromEntries(SEMANTIC_MEMORY_SCOPES.map((s) => [s, bool]))),
  policy: bool,
  site_proposals_enabled: bool,
  learn: {
    anyOf: [
      obj({ available: constBool(true), alias: str, source: oneOfStrings("site", "team") }),
      obj({
        available: constBool(false),
        reason: oneOfStrings(...LEARN_UNAVAILABLE_REASONS),
        message: str,
      }),
    ],
  },
});

const SettingsRead = untyped("MemorySettingsRead", {
  anyOf: [refTo("MemorySettingsLevel"), effectiveSettings],
  description:
    "`level=team`: the Workspace switches; `level=site`: the Site switches and settings; " +
    "`level=effective`: what applies to the active Workspace now.",
});

const levelQuery = (values: readonly string[]) => ({
  level: { type: "string", enum: [...values], description: "Which switch level." },
});

// ---- To review ---------------------------------------------------------------------------

const reviewCard = obj({
  id: uuid,
  pass_id: uuid,
  statement: str,
  kind,
  destination: oneOfStrings("user", "portable", "team", "project_notes"),
  scope: oneOfStrings("user", "portable", "team"),
  allowed_scopes: arr(oneOfStrings("user", "portable", "team")),
  scope_locked: bool,
  save_all_mine: bool,
  project_specific: bool,
  source: oneOfStrings(...MEMORY_CANDIDATE_SOURCES),
  operation: oneOfStrings(...MEMORY_CANDIDATE_OPERATIONS),
  target: nullable(related),
  target_changed: bool,
  confidence: num,
  rationale: str,
  evidence,
  warnings: arr(str),
  policy_conflicts: arr(related),
  near_duplicates: arr(related),
  expires_at: dateTime,
  created_at: dateTime,
});

const ReviewList = untyped(
  "MemoryReviewList",
  obj({
    thread_id: uuid,
    can_curate_workspace: bool,
    candidates: arr(reviewCard),
    skill_hints: arr(obj({ title: str, summary: str })),
    project_notes: nullable(
      obj({
        project_id: uuid,
        access: oneOfStrings("read", "write"),
        available: bool,
        reason: nullable(str),
      }),
    ),
  }),
);

const savedCandidate = obj({ candidate_id: uuid, item: itemDetail });

export const reviewDetails: Readonly<Record<string, CatalogDetail>> = {
  // Quality, Workspace side (`routes/memory-quality.ts`).
  "get /v1/memory/quality/items": {
    query: workspaceItemsQuery,
    response: ItemSignals,
    errors: ["409"],
  },

  "get /v1/memory/quality/passes": {
    response: untyped("MemoryPassSignals", obj({ window_days: int, signals: obj(passSignals) })),
    errors: ["409"],
  },

  "get /v1/memory/quality/queues": { response: QueueHealth, errors: ["409"] },

  // To review (`routes/memory-review.ts`).
  "get /v1/memory/review": {
    query: threadQuery,
    response: ReviewList,
    errors: ["404", "409"],
  },

  "post /v1/memory/review/candidates/{id}/dismiss": {
    body: null,
    response: untyped("MemoryCandidateDismissed", obj({ candidate_id: uuid })),
    errors: ["404", "409"],
  },

  "post /v1/memory/review/candidates/{id}/project-notes": {
    body: named("MemoryCandidateNotesAddBody", notesAddSchema),
    response: untyped(
      "MemoryCandidateNotesAdded",
      obj({ candidate_id: uuid, ...notesAddedFields }),
    ),
    errors: ["404", "409", "422", "503"],
  },

  "post /v1/memory/review/candidates/{id}/project-notes/preview": {
    body: named("MemoryCandidateNotesPreviewBody", notesPreviewSchema),
    bodyOptional: true,
    response: untyped(
      "MemoryCandidateNotesPreview",
      obj({ candidate_id: uuid, ...notesPreviewFields }),
    ),
    responseDescription: "The exact change and its signed `approval` to send back.",
    errors: ["404", "409", "422", "503"],
  },

  "post /v1/memory/review/candidates/{id}/propose": {
    body: named("ProposeMemoryCandidateBody", proposeSchema),
    bodyOptional: true,
    status: 201,
    response: Proposed,
    errors: ["404", "409", "422"],
  },

  "post /v1/memory/review/candidates/{id}/save": {
    body: named("SaveMemoryCandidateBody", saveCandidateSchema),
    bodyOptional: true,
    response: untyped("MemoryCandidateSaved", savedCandidate),
    errors: ["404", "409", "422"],
  },

  "post /v1/memory/review/candidates/{id}/suggest": {
    body: named("SuggestMemoryCandidateBody", suggestSchema),
    bodyOptional: true,
    response: untyped(
      "MemoryCandidateSuggested",
      obj({
        suggestion_id: uuid,
        candidate_id: uuid,
        project_id: uuid,
        state: oneOfStrings("pending"),
        expires_at: dateTime,
        evidence,
      }),
    ),
    errors: ["404", "409"],
  },

  "post /v1/memory/review/save-all": {
    body: named("MemoryCandidateIdsBody", candidateIdsSchema),
    response: untyped("MemoryCandidatesSaved", obj({ saved: arr(savedCandidate) })),
    errors: ["404", "409", "422"],
  },

  "post /v1/memory/review/seen": {
    body: named("MemoryReviewSeenBody", threadQuery.strict()),
    response: untyped("MemoryReviewSeen", obj({ read: int })),
    responseDescription: "How many bell notices were marked read.",
    errors: ["409"],
  },

  "post /v1/memory/review/undo": {
    body: named("MemoryCandidateIdsBody", candidateIdsSchema),
    response: untyped("MemoryCandidatesReopened", obj({ reopened: arr(uuid) })),
    errors: ["404", "409"],
  },

  // Settings (`routes/memory-settings.ts`).
  "get /v1/memory/settings": {
    query: levelQuery(["team", "site", "effective"]),
    requiredQuery: ["level"],
    response: SettingsRead,
    errors: ["409"],
  },

  "put /v1/memory/settings": {
    query: levelQuery(["team", "site"]),
    requiredQuery: ["level"],
    body: named("MemorySettingsBody", z.union([workspacePutSchema, sitePutSchema])),
    response: SettingsLevel,
    responseDescription: "The level's settings after the change.",
    errors: ["409"],
  },
};

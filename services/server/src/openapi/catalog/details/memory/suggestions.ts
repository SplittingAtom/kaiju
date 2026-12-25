import { MEMORY_SUGGESTION_STATE_VALUES } from "@kaiju/db";
import {
  confirmSiteProposalSchema,
  proposeSiteFromCandidateSchema,
  proposeSiteFromItemSchema,
  workspaceSiteProposalListQuerySchema,
} from "../../../../memory/proposals/site/schemas.js";
import {
  approvePreviewSchema,
  approveSchema as approveSuggestionSchema,
  dismissSchema as dismissSuggestionSchema,
} from "../../../../memory/suggestions/decide.js";
import { listQuery as suggestionListQuery } from "../../../../routes/memory-suggestions.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import {
  counts,
  kind,
  person,
  evidence,
  notesPreviewFields,
  notesAddedFields,
  siteProposalCommon,
} from "./shared.js";

const workspaceProposalView = obj({
  ...siteProposalCommon,
  may: obj({ confirm: bool, endorse: bool, withdraw: bool }),
});

const WorkspaceProposal = untyped(
  "WorkspaceSiteProposal",
  obj({ proposal: workspaceProposalView }),
);

const SiteProposed = untyped(
  "WorkspaceSiteProposalChecked",
  obj({
    proposal: workspaceProposalView,
    checks: obj({ warnings: arr(str), policy_conflicts: arr(obj({ id: uuid, version: int })) }),
  }),
);

// ---- Suggestions -------------------------------------------------------------------------

const suggestionCard = obj({
  id: uuid,
  project_id: uuid,
  project_name: str,
  thread_id: uuid,
  statement: str,
  kind,
  evidence,
  suggested_by: person,
  state: oneOfStrings(...MEMORY_SUGGESTION_STATE_VALUES),
  reason: nullable(str),
  created_at: dateTime,
  expires_at: dateTime,
  decided_at: nullable(dateTime),
});

export const suggestionsDetails: Readonly<Record<string, CatalogDetail>> = {
  // Site proposals, Workspace side (`routes/memory-site-proposals.ts`).
  "get /v1/memory/site-proposals": {
    query: workspaceSiteProposalListQuerySchema,
    response: untyped(
      "WorkspaceSiteProposalList",
      obj({ proposals: arr(workspaceProposalView), counts, next_cursor: nullable(str) }),
    ),
    responseDescription: "One page of proposals and how many there are per state.",
    errors: ["409"],
  },

  "post /v1/memory/site-proposals": {
    body: named("ProposeSiteMemoryFromItemBody", proposeSiteFromItemSchema),
    status: 201,
    response: SiteProposed,
    errors: ["404", "409", "422"],
  },

  "get /v1/memory/site-proposals/{id}": { response: WorkspaceProposal, errors: ["404", "409"] },

  "post /v1/memory/site-proposals/{id}/confirm": {
    body: named("ConfirmSiteMemoryProposalBody", confirmSiteProposalSchema),
    bodyOptional: true,
    response: SiteProposed,
    errors: ["404", "409", "422"],
  },

  "post /v1/memory/site-proposals/{id}/endorse": {
    body: null,
    response: WorkspaceProposal,
    errors: ["404", "409"],
  },

  "post /v1/memory/site-proposals/{id}/withdraw": {
    body: null,
    response: WorkspaceProposal,
    errors: ["404", "409"],
  },

  "post /v1/memory/site-proposals/candidates/{candidateId}": {
    body: named("ProposeSiteMemoryFromCandidateBody", proposeSiteFromCandidateSchema),
    status: 201,
    response: SiteProposed,
    errors: ["404", "409", "422"],
  },

  // Suggestions (`routes/memory-suggestions.ts`).
  "get /v1/memory/suggestions": {
    query: suggestionListQuery,
    response: untyped(
      "MemorySuggestionList",
      obj({
        project_id: nullable(uuid),
        can_decide: bool,
        suggestions: arr(suggestionCard),
        mine: arr(suggestionCard),
      }),
    ),
    errors: ["404", "409"],
  },

  "post /v1/memory/suggestions/{id}/approve": {
    body: named("ApproveMemorySuggestionBody", approveSuggestionSchema),
    response: untyped(
      "MemorySuggestionApproved",
      obj({ suggestion_id: uuid, ...notesAddedFields }),
    ),
    errors: ["404", "409", "422", "503"],
  },

  "post /v1/memory/suggestions/{id}/dismiss": {
    body: named("DismissMemorySuggestionBody", dismissSuggestionSchema),
    bodyOptional: true,
    response: untyped(
      "MemorySuggestionDismissed",
      obj({ suggestion_id: uuid, state: oneOfStrings("dismissed") }),
    ),
    errors: ["404", "409"],
  },

  "post /v1/memory/suggestions/{id}/preview": {
    body: named("PreviewMemorySuggestionBody", approvePreviewSchema),
    bodyOptional: true,
    response: untyped(
      "MemorySuggestionPreview",
      obj({ suggestion_id: uuid, ...notesPreviewFields }),
    ),
    responseDescription: "The exact change and its signed `approval` to send back.",
    errors: ["404", "409", "422", "503"],
  },
};

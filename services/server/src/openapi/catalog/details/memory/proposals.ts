import { MEMORY_PROPOSAL_STATE_VALUES } from "@kaiju/db";
import {
  approveSchema as approveProposalSchema,
  reasonSchema,
} from "../../../../memory/proposals/decide.js";
import { proposalListQuerySchema } from "../../../../memory/proposals/list.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import { itemDetail, kind, person, evidence, related, Proposed } from "./shared.js";

// ---- Workspace proposals -----------------------------------------------------------------

const proposalBase = {
  id: uuid,
  statement: str,
  kind,
  rationale: nullable(str),
  state: oneOfStrings(...MEMORY_PROPOSAL_STATE_VALUES),
  proposer: person,
  thread_id: nullable(uuid),
  evidence,
  reason: nullable(str),
  decided_at: nullable(dateTime),
  expires_at: dateTime,
  created_at: dateTime,
};

const ProposalReason = named("MemoryProposalReasonBody", reasonSchema);

const TurnedDown = untyped(
  "MemoryProposalTurnedDown",
  obj({ proposal_id: uuid, back_in_review: bool }),
);

export const proposalsDetails: Readonly<Record<string, CatalogDetail>> = {
  // Workspace proposals (`routes/memory-proposals.ts`).
  "get /v1/memory/proposals": {
    query: proposalListQuerySchema,
    response: untyped(
      "MemoryProposalQueue",
      obj({
        proposals: arr(
          obj({
            ...proposalBase,
            warnings: arr(str),
            near_duplicates: arr(related),
            policy_conflicts: arr(related),
          }),
        ),
        next_cursor: nullable(str),
      }),
    ),
    errors: ["409"],
  },

  "post /v1/memory/proposals/{id}/approve": {
    body: named("ApproveMemoryProposalBody", approveProposalSchema),
    bodyOptional: true,
    response: untyped("MemoryProposalApproved", obj({ proposal_id: uuid, item: itemDetail })),
    errors: ["404", "409", "422"],
  },

  "post /v1/memory/proposals/{id}/dismiss": {
    body: ProposalReason,
    response: TurnedDown,
    errors: ["404", "409"],
  },

  "post /v1/memory/proposals/{id}/repropose": {
    body: null,
    status: 201,
    response: Proposed,
    errors: ["404", "409", "422"],
  },

  "post /v1/memory/proposals/{id}/request-changes": {
    body: ProposalReason,
    response: TurnedDown,
    errors: ["404", "409"],
  },

  "get /v1/memory/proposals/mine": {
    query: proposalListQuerySchema,
    response: untyped(
      "MemoryProposalsMine",
      obj({
        proposals: arr(obj({ ...proposalBase, back_in_review: bool, may_repropose: bool })),
        next_cursor: nullable(str),
      }),
    ),
    errors: ["409"],
  },
};

import {
  approveSiteProposalSchema,
  mergeSiteProposalSchema,
  rejectSiteProposalSchema,
  requestSiteChangesSchema,
  siteProposalListQuerySchema,
} from "../../../../memory/proposals/site/schemas.js";
import { siteItemsQuery } from "../../../../routes/memory-quality.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import {
  counts,
  itemDetail,
  person,
  related,
  siteProposalCommon,
  ItemSignals,
  QueueHealth,
  passSignals,
  preview,
} from "./shared.js";

const siteProposalView = obj({
  ...siteProposalCommon,
  from_workspace: obj({ id: uuid, name: str }),
  decided_by: nullable(person),
  may: obj({ decide: bool, decide_blocked: nullable(oneOfStrings("own_proposal", "confirmed")) }),
});

const SiteProposal = untyped("SiteMemoryProposal", obj({ proposal: siteProposalView }));

const SiteDecision = untyped(
  "SiteMemoryProposalDecision",
  obj({ proposal: siteProposalView, item: itemDetail }),
);

export const siteDetails: Readonly<Record<string, CatalogDetail>> = {
  "post /v1/site/memory/workbench/preview": preview,

  "get /v1/site/memory/proposals": {
    query: siteProposalListQuerySchema,
    response: untyped(
      "SiteMemoryProposalList",
      obj({ proposals: arr(siteProposalView), counts, next_cursor: nullable(str) }),
    ),
    responseDescription: "One page of proposals and how many there are per state.",
  },

  "get /v1/site/memory/proposals/{id}": {
    response: untyped(
      "SiteMemoryProposalChecked",
      obj({
        proposal: siteProposalView,
        checks: obj({
          secret: bool,
          warnings: arr(str),
          near_duplicates: arr(obj({ id: uuid, version: int, statement: str, policy: bool })),
          policy_conflicts: arr(related),
        }),
      }),
    ),
    errors: ["404"],
  },

  "post /v1/site/memory/proposals/{id}/approve": {
    body: named("ApproveSiteMemoryProposalBody", approveSiteProposalSchema),
    bodyOptional: true,
    response: SiteDecision,
    errors: ["404", "409", "422"],
  },

  "post /v1/site/memory/proposals/{id}/merge": {
    body: named("MergeSiteMemoryProposalBody", mergeSiteProposalSchema),
    response: SiteDecision,
    errors: ["404", "409", "422"],
  },

  "post /v1/site/memory/proposals/{id}/reject": {
    body: named("RejectSiteMemoryProposalBody", rejectSiteProposalSchema),
    response: SiteProposal,
    errors: ["404", "409"],
  },

  "post /v1/site/memory/proposals/{id}/request-changes": {
    body: named("RequestSiteMemoryChangesBody", requestSiteChangesSchema),
    response: SiteProposal,
    errors: ["404", "409"],
  },

  "get /v1/site/memory/proposals/items/{itemId}/provenance": {
    response: untyped(
      "SiteMemoryItemProvenance",
      obj({
        set_by: oneOfStrings("workspace", "site"),
        "from_proposals?": arr(
          obj({
            version: int,
            proposal_id: uuid,
            from_workspace: nullable(obj({ id: uuid, name: str })),
          }),
        ),
      }),
    ),
    responseDescription: 'Site curators get `from_proposals`; everyone else `{set_by: "site"}`.',
    errors: ["404"],
  },

  "get /v1/site/memory/quality/items": { query: siteItemsQuery, response: ItemSignals },

  "get /v1/site/memory/quality/passes": {
    response: untyped(
      "SiteMemoryPassSignals",
      obj({
        window_days: int,
        totals: obj(passSignals),
        workspaces: arr(obj({ team_id: uuid, name: str, ...passSignals })),
      }),
    ),
  },

  "get /v1/site/memory/quality/queues": { response: QueueHealth },
};

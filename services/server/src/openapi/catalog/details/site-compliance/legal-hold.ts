import { legalHoldStatus } from "@kaiju/db";
import {
  requestHoldSchema,
  requestReleaseSchema,
  requestSiteHoldSchema,
} from "../../../../legal-hold/schemas.js";
import { named, untyped, type CatalogDetail, type ErrorStatus } from "../../build.js";
import { arr, bool, dateTime, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import { person } from "./shared.js";

// --- Legal holds -------------------------------------------------------------------------

const holdCommon = {
  reason: str,
  status: oneOfStrings(...legalHoldStatus.enumValues),
  requestedBy: person,
  requestedAt: dateTime,
  approvedBy: nullable(person),
  approvedAt: nullable(dateTime),
  selfApproved: bool,
  closedBy: nullable(person),
  closedAt: nullable(dateTime),
  release: nullable(
    obj({ requestedBy: nullable(person), requestedAt: nullable(dateTime), reason: nullable(str) }),
  ),
  releasedBy: nullable(person),
  releasedAt: nullable(dateTime),
  releaseSelfApproved: bool,
  actions: {
    ...obj({
      approve: bool,
      deny: bool,
      withdraw: bool,
      requestRelease: bool,
      approveRelease: bool,
      denyRelease: bool,
      withdrawRelease: bool,
    }),
    description: "What the viewer may do (a courtesy; the server decides again).",
  },
};

const workspaceHold = obj({
  id: uuid,
  team: obj({ id: uuid, slug: str, name: str }),
  scope: oneOfStrings("team", "user"),
  subject: nullable(person),
  ...holdCommon,
});

const siteHold = obj({ id: uuid, ...holdCommon });

const Hold = untyped("LegalHoldResponse", obj({ hold: workspaceHold }));

const SiteHold = untyped("SiteLegalHoldResponse", obj({ hold: siteHold }));

const HOLD_ERRORS: readonly ErrorStatus[] = ["404", "409"];

const holdDecision = { body: null, response: Hold, errors: HOLD_ERRORS } as const;

const siteHoldDecision = { body: null, response: SiteHold, errors: HOLD_ERRORS } as const;

const ReleaseBody = named("LegalHoldReleaseBody", requestReleaseSchema);

export const legalHoldDetails: Readonly<Record<string, CatalogDetail>> = {
  // Workspace legal holds
  "get /v1/site/legal-hold": {
    response: untyped(
      "LegalHoldList",
      obj({ holds: arr(workspaceHold), selfApprovalAllowed: bool }),
    ),
    responseDescription: "Holds about the viewer are not listed. No query parameters accepted.",
  },

  "post /v1/site/legal-hold": {
    body: named("RequestLegalHoldBody", requestHoldSchema),
    status: 201,
    response: Hold,
    errors: ["404"],
  },

  "get /v1/site/legal-hold/{id}": { response: Hold, errors: ["404"] },

  "post /v1/site/legal-hold/{id}/approve": holdDecision,

  "post /v1/site/legal-hold/{id}/deny": holdDecision,

  "post /v1/site/legal-hold/{id}/release": { ...holdDecision, body: ReleaseBody },

  "post /v1/site/legal-hold/{id}/release/approve": holdDecision,

  "post /v1/site/legal-hold/{id}/release/deny": holdDecision,

  "post /v1/site/legal-hold/{id}/release/withdraw": holdDecision,

  "post /v1/site/legal-hold/{id}/withdraw": holdDecision,

  // Site-wide legal holds
  "get /v1/site/site-legal-hold": {
    response: untyped(
      "SiteLegalHoldList",
      obj({
        holds: arr(siteHold),
        active: { ...bool, description: "Site memory is held now." },
        selfApprovalAllowed: bool,
      }),
    ),
    responseDescription: "No query parameters accepted.",
  },

  "post /v1/site/site-legal-hold": {
    body: named("RequestSiteLegalHoldBody", requestSiteHoldSchema),
    status: 201,
    response: SiteHold,
  },

  "get /v1/site/site-legal-hold/{id}": { response: SiteHold, errors: ["404"] },

  "post /v1/site/site-legal-hold/{id}/approve": siteHoldDecision,

  "post /v1/site/site-legal-hold/{id}/deny": siteHoldDecision,

  "post /v1/site/site-legal-hold/{id}/release": { ...siteHoldDecision, body: ReleaseBody },

  "post /v1/site/site-legal-hold/{id}/release/approve": siteHoldDecision,

  "post /v1/site/site-legal-hold/{id}/release/deny": siteHoldDecision,

  "post /v1/site/site-legal-hold/{id}/release/withdraw": siteHoldDecision,

  "post /v1/site/site-legal-hold/{id}/withdraw": siteHoldDecision,
};

import { EGRESS_PRESETS } from "@kaiju/db";
import { decisionBodySchema, headersBodySchema } from "../../../../routes/team-egress.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import { EgressRequestDecision, EgressRequestList } from ".././team-shared.js";

// --- Egress -----------------------------------------------------------------------------------

const teamEgressEntry = obj({
  domain: str,
  preset: nullable(oneOfStrings(...EGRESS_PRESETS)),
  in_ceiling: bool,
  shared_hosting: bool,
  enabled: bool,
  enabled_by: nullable(uuid),
  enabled_at: nullable(dateTime),
  header_names: arr(str),
  headers_updated_at: nullable(dateTime),
});

const EgressDomainEnabled = untyped(
  "TeamEgressDomainEnabled",
  obj({ domain: str, enabled: { type: "boolean", const: true }, settled_requests: int }),
);

export const egressDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/team/egress": {
    response: untyped("TeamEgress", obj({ domains: arr(teamEgressEntry), header_injection: bool })),
    responseDescription: "Header names are empty for members who are not team admins.",
  },

  "delete /v1/team/egress/domains/{domain}": {
    query: {
      expected: {
        type: "string",
        enum: ["enabled_without_headers"],
        description: "Refuse (409 `injected_headers`) rather than delete injected header values.",
      },
    },
    status: 204,
    errors: ["404", "409"],
  },

  "put /v1/team/egress/domains/{domain}": {
    body: null,
    query: {
      expected: {
        type: "string",
        enum: ["disabled"],
        description: "The approved before-state; 409 `changed_since_approval` if already enabled.",
      },
    },
    response: EgressDomainEnabled,
    responseDescription: "The domain was already enabled (nothing changed).",
    otherSuccess: {
      "201": { response: EgressDomainEnabled, description: "The domain was newly enabled." },
    },
    errors: ["409"],
  },

  "delete /v1/team/egress/domains/{domain}/headers": { status: 204, errors: ["404"] },

  "put /v1/team/egress/domains/{domain}/headers": {
    body: named("TeamEgressHeadersBody", headersBodySchema),
    response: untyped("TeamEgressHeaderNames", obj({ domain: str, header_names: arr(str) })),
    errors: ["404", "422", "503"],
  },

  "get /v1/team/egress/requests": {
    query: {
      status: {
        type: "string",
        enum: ["pending", "approved", "denied", "all"],
        default: "pending",
      },
    },
    response: EgressRequestList,
  },

  "post /v1/team/egress/requests/{id}": {
    body: named("TeamEgressDecisionBody", decisionBodySchema),
    response: EgressRequestDecision,
    errors: ["404", "409", "422"],
  },
};

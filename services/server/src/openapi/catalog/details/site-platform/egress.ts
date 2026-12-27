import { EGRESS_PRESETS } from "@kaiju/db";
import { addCeilingBodySchema, ceilingMembershipBodySchema } from "../../../../egress/schemas.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";

// --- Egress ceiling ----------------------------------------------------------------------------

const ceilingEntry = obj({
  domain: str,
  preset: nullable(oneOfStrings(...EGRESS_PRESETS)),
  in_ceiling: bool,
  internal: bool,
  note: nullable(str),
  shared_hosting: bool,
  created_by: nullable(uuid),
  created_at: dateTime,
  updated_at: dateTime,
});

const Ceiling = untyped(
  "SiteEgressCeiling",
  obj({ domains: arr(ceilingEntry), presets: arr(oneOfStrings(...EGRESS_PRESETS)) }),
);

const CeilingAdded = untyped(
  "SiteEgressCeilingAdded",
  obj({ domain: ceilingEntry, warnings: arr(str) }),
);

export const egressDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/site/egress-ceiling": { response: Ceiling },

  "post /v1/site/egress-ceiling": {
    body: named("AddSiteEgressCeilingDomainBody", addCeilingBodySchema),
    status: 201,
    response: CeilingAdded,
    responseDescription: "The domain is new in the ceiling; `warnings` names shared hosting.",
    otherSuccess: {
      "200": {
        response: CeilingAdded,
        description:
          "A listed domain (out of the ceiling) was put back in; `warnings` names shared hosting.",
      },
    },
    errors: ["409"],
  },

  "delete /v1/site/egress-ceiling/{domain}": { status: 204, errors: ["404", "409"] },

  "put /v1/site/egress-ceiling/presets/{preset}": {
    body: named("SiteEgressPresetMembershipBody", ceilingMembershipBodySchema),
    response: Ceiling,
    errors: ["404"],
  },
};

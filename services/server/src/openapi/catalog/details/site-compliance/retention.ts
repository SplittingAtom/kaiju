import { RETENTION_PERIODS } from "../../../../retention/periods.js";
import { bodySchema as retentionBodySchema } from "../../../../routes/site-retention.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { bool, dateTime, nullable, obj, oneOfStrings } from "../../json.js";

// --- Retention ---------------------------------------------------------------------------

const period = oneOfStrings(...RETENTION_PERIODS);

const maximumView = {
  maximum: { ...period, description: "The maximum as chosen (in force or pending)." },
  applied: { ...period, description: "In force now." },
  pending: nullable(obj({ maximum: period, effectiveAt: dateTime })),
};

const RetentionMaximum = untyped("SiteRetentionMaximum", obj(maximumView));

export const retentionDetails: Readonly<Record<string, CatalogDetail>> = {
  // Retention maximum
  "get /v1/site/retention": {
    response: untyped(
      "SiteRetentionState",
      obj({
        ...maximumView,
        paused: { ...bool, description: "Retention sweeps are paused on this site." },
      }),
    ),
  },

  "put /v1/site/retention": {
    body: named("SiteRetentionBody", retentionBodySchema),
    response: RetentionMaximum,
    responseDescription:
      "Lowering is scheduled after the grace period (`pending`); raising applies now.",
  },

  "delete /v1/site/retention/pending": {
    response: RetentionMaximum,
    errors: ["404"],
  },
};

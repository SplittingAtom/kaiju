import { manifestSchema, sourceSchema } from "../../../../routes/skill-promotions.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import { packageFile, catalogScorecard, draft, manifestModelAnswer, verdict } from "./shared.js";

// --- Promotions (`routes/skill-promotions.ts` planJson) ---

const promotionPlan = obj({
  name: str,
  semver: str,
  packageHash: str,
  files: arr(packageFile),
  fixtures: arr(packageFile),
  fromConversation: bool,
  newSkill: bool,
  scorecard: nullable(catalogScorecard),
  verdict,
  refusals: arr(obj({ code: str, message: str })),
});

export const promotionDetails: Readonly<Record<string, CatalogDetail>> = {
  "post /v1/skills/promotions": {
    body: named("PromoteSkillBody", sourceSchema),
    status: 201,
    response: untyped(
      "SkillPromotionSubmitted",
      obj({ state: oneOfStrings("submitted"), registryVersionId: uuid }),
    ),
    responseDescription: "Submitted to the Site Registry.",
    otherSuccess: {
      "202": {
        response: untyped(
          "SkillPromotionRequested",
          obj({ state: oneOfStrings("requested"), requestId: uuid }),
        ),
        description: "Queued for a Team admin to confirm.",
      },
    },
    errors: ["404", "409", "422", "503"],
  },

  "post /v1/skills/promotions/manifest": {
    body: named("PromotionManifestBody", manifestSchema),
    status: 201,
    response: untyped("PromotionManifestCreated", obj({ draft, ...manifestModelAnswer })),
    errors: ["404", "409", "413", "422", "429", "502", "503"],
  },

  "get /v1/skills/promotions/preview": {
    query: sourceSchema,
    response: untyped("SkillPromotionPreview", promotionPlan),
    errors: ["404", "409", "503"],
  },
};

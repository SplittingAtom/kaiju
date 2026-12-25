import { catalogSkillEvalScorecardSchema, SCAN_VERDICTS, teamEvalCapSchema } from "@kaiju/protocol";
import { z } from "zod";
import { declineSchema } from "../../../../routes/skill-promotions.js";
import { decisionSchema, settingsSchema } from "../../../../routes/team-skill-review.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import { review } from "./shared.js";

const Settings = named(
  "TeamSkillSettings",
  z.object({
    personalSkillsDisabled: z.boolean(),
    membersMayAddCatalog: z.boolean(),
    buildersMayInstallCatalog: z.boolean(),
    buildersMayPromote: z.boolean(),
    evalJudgeAlias: z.string().nullable(),
    evalCap: teamEvalCapSchema,
  }),
);

// --- Promote to Site requests (`routes/skill-promotions.ts`) ---

const pendingRequestZod = z.object({
  id: z.string(),
  skillId: z.string(),
  version: z.number().int(),
  semver: z.string(),
  requestedBy: z.string(),
  createdAt: z.string(),
});

const packageFile = z.object({ path: z.string(), size: z.number().int() });

const promotionPreview = named(
  "TeamSkillPromotionPreview",
  z.union([
    z.object({
      request: pendingRequestZod,
      name: z.string(),
      semver: z.string(),
      packageHash: z.string(),
      files: z.array(packageFile),
      fixtures: z.array(packageFile),
      fromConversation: z.boolean(),
      newSkill: z.boolean(),
      scorecard: catalogSkillEvalScorecardSchema.nullable(),
      verdict: z.enum(SCAN_VERDICTS),
      refusals: z.array(z.object({ code: z.string(), message: z.string() })),
    }),
    z.object({
      request: pendingRequestZod,
      code: z.enum(["not_found", "legacy"]),
      message: z.string(),
    }),
  ]),
);

export const reviewPromotionsDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/team/skill-promotions": {
    response: named(
      "TeamSkillPromotionRequestList",
      z.object({ requests: z.array(pendingRequestZod) }),
    ),
  },

  "get /v1/team/skill-promotions/{id}": {
    response: promotionPreview,
    responseDescription:
      "The request with what would leave the team, or the request with the reason it can no longer be prepared (`code`, `message`).",
    errors: ["404", "503"],
  },

  "post /v1/team/skill-promotions/{id}/confirm": {
    body: null,
    status: 201,
    response: untyped(
      "TeamSkillPromotionSubmitted",
      obj({ state: oneOfStrings("submitted"), registryVersionId: uuid }),
    ),
    responseDescription: "Submitted to the Site catalog; a 422 lists the Site rules it fails.",
    errors: ["404", "409", "422", "503"],
  },

  "post /v1/team/skill-promotions/{id}/decline": {
    body: named("DeclineSkillPromotionBody", declineSchema),
    response: untyped("TeamSkillPromotionDeclined", obj({ state: oneOfStrings("declined") })),
    errors: ["404", "409"],
  },

  "get /v1/team/skill-review": {
    query: {
      status: {
        type: "string",
        enum: ["pending", "approved", "rejected", "all"],
        description: "Which reviews to list (default `pending`).",
      },
      limit: { type: "integer", minimum: 1, maximum: 200, description: "Page size (1-200)." },
      cursor: { type: "string", description: "`nextCursor` from the previous page." },
    },
    response: untyped(
      "TeamSkillReviewList",
      obj({ reviews: arr(review), nextCursor: nullable(str) }),
    ),
  },

  "post /v1/team/skill-review/{skillId}/versions/{version}": {
    body: named("TeamSkillReviewDecisionBody", decisionSchema),
    response: untyped("TeamSkillReviewDecision", obj({ review })),
    errors: ["404", "409", "422"],
  },

  "get /v1/team/skill-review/settings": { response: Settings },

  "put /v1/team/skill-review/settings": {
    body: named("TeamSkillSettingsBody", settingsSchema),
    response: Settings,
    errors: ["422"],
  },
};

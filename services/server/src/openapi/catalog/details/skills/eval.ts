import {
  SKILL_EVAL_MODES,
  skillEvalEstimateSchema,
  skillEvalRunModelSchema,
  skillEvalRunSchema,
  skillEvalStartedSchema,
  startSkillEvalBodySchema,
} from "@kaiju/protocol";
import { z } from "zod";
import { named, type CatalogDetail } from "../../build.js";
import { oneOfStrings, uuid } from "../../json.js";

const evalMode = oneOfStrings(...SKILL_EVAL_MODES);

// --- Evals (`@kaiju/protocol` skill-evals `api.ts`) ---

const SkillEvalRun = named("SkillEvalRun", skillEvalRunSchema);

const SkillEvalStarted = named("SkillEvalStarted", skillEvalStartedSchema);

const SkillEvalEstimateAnswer = named(
  "SkillEvalEstimateAnswer",
  z.object({
    estimate: skillEvalEstimateSchema,
    runModel: skillEvalRunModelSchema,
    /** Why a Run would be refused now (shown before the click); null when it would start. */
    blocked: z.object({ code: z.string(), message: z.string() }).nullable(),
  }),
);

const evalModeQuery = {
  mode: { ...evalMode, default: "full", description: "The run mode to estimate." },
};

const RUN_VIEW_NOTE =
  "Cost fields are left out, and `costsHidden: true` added, for anyone but the run's starter and Team admins.";

export const evalDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/skill-evals": {
    query: {
      draft_id: { ...uuid, description: "The draft's runs." },
      scope: { ...oneOfStrings("team", "personal"), description: "With `skill_id`." },
      skill_id: { ...uuid, description: "A saved skill's runs (with `scope`)." },
    },
    response: named("SkillEvalRunList", z.object({ evals: z.array(skillEvalRunSchema) })),
    responseDescription: RUN_VIEW_NOTE,
  },

  "get /v1/skill-evals/{id}": {
    response: SkillEvalRun,
    responseDescription: RUN_VIEW_NOTE,
    errors: ["404"],
  },

  "post /v1/skill-evals/{id}/cancel": {
    body: null,
    status: 202,
    response: SkillEvalRun,
    responseDescription: `The cancel is accepted; the run as it stands. ${RUN_VIEW_NOTE}`,
    errors: ["404", "409"],
  },

  "get /v1/skill-evals/{id}/events": {
    produces: "text/event-stream",
    responseDescription: "`skill.eval.progress` and `skill.eval.completed` events.",
    otherSuccess: {
      "204": { description: "A finished eval's reconnect (with `Last-Event-ID`): stop listening." },
    },
    errors: ["404", "429"],
  },

  "post /v1/skills/{scope}/{id}/versions/{seq}/evals": {
    body: named("StartSkillEvalBody", startSkillEvalBodySchema),
    status: 202,
    response: SkillEvalStarted,
    errors: ["404", "409", "422", "503"],
  },

  "get /v1/skills/{scope}/{id}/versions/{seq}/evals/estimate": {
    query: evalModeQuery,
    response: SkillEvalEstimateAnswer,
    errors: ["404", "409", "422", "503"],
  },

  "post /v1/skills/drafts/{id}/evals": {
    body: named("StartSkillEvalBody", startSkillEvalBodySchema),
    status: 202,
    response: SkillEvalStarted,
    errors: ["404", "409", "422", "503"],
  },

  "get /v1/skills/drafts/{id}/evals/estimate": {
    query: evalModeQuery,
    response: SkillEvalEstimateAnswer,
    errors: ["404", "409", "422", "503"],
  },
};

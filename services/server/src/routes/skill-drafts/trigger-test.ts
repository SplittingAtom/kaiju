import {
  TRIGGER_TEST_MAX_PROMPTS,
  TRIGGER_TEST_PROMPT_MAX_CHARS,
  triggerTestEstimateRequestSchema,
  triggerTestRequestSchema,
  type TriggerTestEstimate,
  type TriggerTestPrompt,
} from "@kaiju/protocol";
import { withTeam } from "@kaiju/db";
import { Hono } from "hono";
import type { TeamVariables } from "../../authz/middleware.js";
import { hitRateLimit } from "../../rate-limit.js";
import { param } from "../../http/request.js";
import { readFile, visibleDraft } from "../../skills/drafts/records.js";
import { parseSkillMd } from "../../skills/skill-md.js";
import type { TriggerTester } from "../../skills/trigger-test/tester.js";
import type { SkillText } from "../../skills/trigger-test/prompt.js";
import { error, idSchema, type Ctx, type DraftKit } from "./shared.js";

/** Trigger tests per member: each is one or two small model calls. */
export const TRIGGER_TEST_RATE = { windowMs: 10 * 60_000, max: 20 } as const;

const PROMPTS_RULE = `Up to ${TRIGGER_TEST_MAX_PROMPTS} prompts of 1 to ${TRIGGER_TEST_PROMPT_MAX_CHARS} characters.`;

/**
 * The skill builder's trigger test (KOBE-964, spec skill-builder SB-13): `POST /:id/trigger-test/
 * estimate` and `POST /:id/trigger-test` (contract `@kaiju/protocol` skill-trigger-test.ts). The
 * draft is the caller's to edit (`visibleDraft`, else 404); its SKILL.md description is what is
 * tested. Run is refused with 409 `estimate_stale` and the new estimate unless the estimate the
 * member saw still holds: same draft revision, calls, prompt count and texts (`promptsHash`) and
 * the same model (the team default may have changed since).
 */
export function draftTriggerTestRoutes(kit: DraftKit): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const { deps, db, ctxOf, json } = kit;

  const unavailable = (c: Ctx) =>
    error(
      c,
      503,
      "model_calls_unavailable",
      "This server has no model gateway for its own calls, so it can't run a trigger test.",
    );

  /** The draft's rev and SKILL.md name and description, or the answer to send. */
  async function load(c: Ctx, id: string): Promise<{ rev: number; skill: SkillText } | Response> {
    const ctx = ctxOf(c);
    const loaded = await withTeam(db, ctx.teamId, async (tx) => {
      const draft = await visibleDraft(tx, ctx.teamId, id, ctx.viewer);
      return draft ? { draft, md: await readFile(tx, ctx.teamId, id, "SKILL.md") } : null;
    });
    if (!loaded) return error(c, 404, "not_found", "No such draft.");
    const parsed = loaded.md ? parseSkillMd(loaded.md.bytes) : "SKILL.md is missing.";
    if (typeof parsed === "string")
      return error(c, 422, "invalid_skill_md", `${parsed} Fix SKILL.md to test its description.`);
    return {
      rev: loaded.draft.rev,
      skill: { name: parsed.name, description: parsed.description },
    };
  }

  async function estimateOf(
    tester: TriggerTester,
    c: Ctx,
    rev: number,
    skill: SkillText,
    prompts: readonly TriggerTestPrompt[] | undefined,
  ): Promise<TriggerTestEstimate | Response> {
    const made = await tester.estimate(ctxOf(c).teamId, skill, prompts);
    if (!made.ok) return error(c, 422, made.code, made.message);
    return { rev, ...made.estimate };
  }

  app.post("/:id/trigger-test/estimate", async (c) => {
    const id = param(c, "id", idSchema);
    if (!id.success) return error(c, 404, "not_found", "No such draft.");
    const prompts = triggerTestEstimateRequestSchema.safeParse((await json(c)) ?? {});
    if (!prompts.success) return error(c, 400, "invalid_request", PROMPTS_RULE);
    if (!deps.skillTriggerTests) return unavailable(c);
    const draft = await load(c, id.data);
    if (draft instanceof Response) return draft;
    const estimate = await estimateOf(
      deps.skillTriggerTests,
      c,
      draft.rev,
      draft.skill,
      prompts.data.prompts,
    );
    return estimate instanceof Response ? estimate : c.json(estimate);
  });

  app.post("/:id/trigger-test", async (c) => {
    const id = param(c, "id", idSchema);
    if (!id.success) return error(c, 404, "not_found", "No such draft.");
    const body = triggerTestRequestSchema.safeParse((await json(c)) ?? {});
    if (!body.success)
      return error(
        c,
        400,
        "invalid_request",
        `Send the estimate you saw as estimated, and the same prompts. ${PROMPTS_RULE}`,
      );
    if (!deps.skillTriggerTests) return unavailable(c);
    const draft = await load(c, id.data);
    if (draft instanceof Response) return draft;
    const prompts = body.data.prompts;
    const seen = body.data.estimated;
    // What runs is what was estimated: the fresh estimate must match on every bound field.
    const estimate = await estimateOf(deps.skillTriggerTests, c, draft.rev, draft.skill, prompts);
    if (estimate instanceof Response) return estimate;
    if (
      seen.rev !== estimate.rev ||
      seen.calls !== estimate.calls ||
      seen.prompts !== estimate.prompts ||
      seen.model !== estimate.model ||
      seen.promptsHash !== estimate.promptsHash
    ) {
      return error(
        c,
        409,
        "estimate_stale",
        "The draft, the prompts or the model changed since the estimate. Review the new estimate and run the trigger test again.",
        { estimate },
      );
    }
    const user = c.get("user").id;
    if (!(await hitRateLimit(db, `skill-trigger-test:${user}`, TRIGGER_TEST_RATE)))
      return error(c, 429, "rate_limited", "Too many trigger tests. Wait a few minutes.");
    const ran = await deps.skillTriggerTests.run({
      teamId: ctxOf(c).teamId,
      userId: user,
      skill: draft.skill,
      prompts,
      model: estimate.model,
    });
    if (!ran.ok && ran.code === "model_changed") {
      const fresh = await estimateOf(deps.skillTriggerTests, c, draft.rev, draft.skill, prompts);
      if (fresh instanceof Response) return fresh;
      return error(c, 409, "estimate_stale", ran.message, { estimate: fresh });
    }
    if (!ran.ok) {
      const status =
        ran.code === "call_failed" || ran.code === "unreadable_reply"
          ? 502
          : ran.code === "too_large"
            ? 413
            : ran.code === "busy"
              ? 409
              : 422;
      return c.json({ code: ran.code, message: ran.message }, status);
    }
    return c.json({ rev: draft.rev, ...ran.outcome });
  });

  return app;
}

-- run_usage kind `orbit` (KOBE-1038, spec agent-builder 5.15, §11 choice 9): an Orbit eval Job's
-- own model calls, billed to the member who started the eval. The Job presents its eval id as the
-- sandbox, so its row names that sandbox (`orbit_evals.id`) and no run, as a `run` row without a
-- run; until now those calls were written as `run`. Billed like any member call (no change to
-- kobe_count_model_spend; not the skill eval cap). NOT VALID, no VALIDATE, as 0192, 0229, 0230,
-- 0276, 0290, 0293 and 0317: every existing row passes by construction, and the previous release
-- writes only kinds both CHECKs still accept.
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind" CHECK ("run_usage"."kind" IN ('run', 'title', 'followups', 'eval', 'eval_judge', 'skill_manifest', 'memory_learn', 'memory_embed', 'smart_starters', 'skill_trigger_test', 'context_starters', 'agent_dry_run', 'orbit')) NOT VALID;--> statement-breakpoint
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind_shape";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind_shape" CHECK (("run_usage"."kind" IN ('run', 'eval') AND "run_usage"."sandbox_id" IS NOT NULL) OR ("run_usage"."kind" = 'orbit' AND "run_usage"."sandbox_id" IS NOT NULL AND "run_usage"."run_id" IS NULL) OR ("run_usage"."kind" IN ('skill_manifest', 'smart_starters', 'skill_trigger_test', 'context_starters', 'agent_dry_run') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NULL) OR ("run_usage"."kind" = 'memory_embed' AND "run_usage"."sandbox_id" IS NULL) OR ("run_usage"."kind" NOT IN ('run', 'eval', 'orbit', 'skill_manifest', 'smart_starters', 'skill_trigger_test', 'context_starters', 'agent_dry_run', 'memory_embed') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NOT NULL)) NOT VALID;

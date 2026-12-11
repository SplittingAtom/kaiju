-- run_usage kind `skill_trigger_test` (KOBE-964, spec skill-builder SB-13): the skill builder's
-- trigger test, a member-started call that asks the member's model which prompts the draft's
-- description would fire. No run triggers it, so like `skill_manifest` its row names no sandbox
-- and no run; it is billed to the member (no change to kobe_count_model_spend). NOT VALID, no
-- VALIDATE, as 0192, 0229, 0230 and 0276: every existing row passes by construction, and the
-- previous release writes only kinds both CHECKs still accept.
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind" CHECK ("run_usage"."kind" IN ('run', 'title', 'followups', 'eval', 'eval_judge', 'skill_manifest', 'memory_learn', 'memory_embed', 'smart_starters', 'skill_trigger_test')) NOT VALID;--> statement-breakpoint
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind_shape";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind_shape" CHECK (("run_usage"."kind" IN ('run', 'eval') AND "run_usage"."sandbox_id" IS NOT NULL) OR ("run_usage"."kind" IN ('skill_manifest', 'smart_starters', 'skill_trigger_test') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NULL) OR ("run_usage"."kind" = 'memory_embed' AND "run_usage"."sandbox_id" IS NULL) OR ("run_usage"."kind" NOT IN ('run', 'eval', 'skill_manifest', 'smart_starters', 'skill_trigger_test', 'memory_embed') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NOT NULL)) NOT VALID;

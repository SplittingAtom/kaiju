-- run_usage kind `context_starters` (KOBE-1001, spec smart-starters CS-3): a member's context-aware
-- starters call, which writes starters for the files and tables they attached to a new
-- conversation. No run triggers it, so like `skill_manifest` its row names no sandbox and no run;
-- it is billed to the member (no change to kobe_count_model_spend). NOT VALID, no VALIDATE, as
-- 0192, 0229, 0230, 0276 and 0290: every existing row passes by construction, and the previous
-- release writes only kinds both CHECKs still accept.
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind" CHECK ("run_usage"."kind" IN ('run', 'title', 'followups', 'eval', 'eval_judge', 'skill_manifest', 'memory_learn', 'memory_embed', 'smart_starters', 'skill_trigger_test', 'context_starters')) NOT VALID;--> statement-breakpoint
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind_shape";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind_shape" CHECK (("run_usage"."kind" IN ('run', 'eval') AND "run_usage"."sandbox_id" IS NOT NULL) OR ("run_usage"."kind" IN ('skill_manifest', 'smart_starters', 'skill_trigger_test', 'context_starters') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NULL) OR ("run_usage"."kind" = 'memory_embed' AND "run_usage"."sandbox_id" IS NULL) OR ("run_usage"."kind" NOT IN ('run', 'eval', 'skill_manifest', 'smart_starters', 'skill_trigger_test', 'context_starters', 'memory_embed') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NOT NULL)) NOT VALID;

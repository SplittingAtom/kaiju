-- run_usage kind `smart_starters` (KOBE-894): the Smart Starters job's model call, which rewords a
-- Workspace's popular topics into generic starters. A server call no run triggers (a nightly or
-- on-demand refresh), so like `skill_manifest` its row names no sandbox and no run. NOT VALID, no
-- VALIDATE, as 0192, 0229 and 0230: every existing row passes by construction, and the previous
-- release writes only kinds both CHECKs still accept.
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind" CHECK ("run_usage"."kind" IN ('run', 'title', 'followups', 'eval', 'eval_judge', 'skill_manifest', 'memory_learn', 'memory_embed', 'smart_starters')) NOT VALID;--> statement-breakpoint
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind_shape";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind_shape" CHECK (("run_usage"."kind" IN ('run', 'eval') AND "run_usage"."sandbox_id" IS NOT NULL) OR ("run_usage"."kind" IN ('skill_manifest', 'smart_starters') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NULL) OR ("run_usage"."kind" = 'memory_embed' AND "run_usage"."sandbox_id" IS NULL) OR ("run_usage"."kind" NOT IN ('run', 'eval', 'skill_manifest', 'smart_starters', 'memory_embed') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NOT NULL)) NOT VALID;

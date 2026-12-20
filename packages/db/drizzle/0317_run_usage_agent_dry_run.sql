-- run_usage kind `agent_dry_run` (KOBE-1034, spec agent-builder 5.8, §11 choice 9): the Agent
-- builder's dry run, one model call that lists the tool calls a draft would make for a member's
-- sample request and runs none of them. A member's own request (from the builder or their chat
-- agent's `dry_run_agent_draft`): no run triggers the call itself, so like `skill_manifest` its row
-- names no sandbox and no run; it is billed to the member (no change to kobe_count_model_spend).
-- NOT VALID, no VALIDATE, as 0192, 0229, 0230, 0276, 0290 and 0293: every existing row passes by
-- construction, and the previous release writes only kinds both CHECKs still accept.
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind" CHECK ("run_usage"."kind" IN ('run', 'title', 'followups', 'eval', 'eval_judge', 'skill_manifest', 'memory_learn', 'memory_embed', 'smart_starters', 'skill_trigger_test', 'context_starters', 'agent_dry_run')) NOT VALID;--> statement-breakpoint
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind_shape";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind_shape" CHECK (("run_usage"."kind" IN ('run', 'eval') AND "run_usage"."sandbox_id" IS NOT NULL) OR ("run_usage"."kind" IN ('skill_manifest', 'smart_starters', 'skill_trigger_test', 'context_starters', 'agent_dry_run') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NULL) OR ("run_usage"."kind" = 'memory_embed' AND "run_usage"."sandbox_id" IS NULL) OR ("run_usage"."kind" NOT IN ('run', 'eval', 'skill_manifest', 'smart_starters', 'skill_trigger_test', 'context_starters', 'agent_dry_run', 'memory_embed') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NOT NULL)) NOT VALID;

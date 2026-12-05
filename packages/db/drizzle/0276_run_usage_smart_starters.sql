-- run_usage kind `smart_starters` (KOBE-894): the Smart Starters job's model call, which rewords a
-- Workspace's popular topics into generic starters. A server call no run triggers (a nightly or
-- on-demand refresh), so like `skill_manifest` its row names no sandbox and no run. NOT VALID, no
-- VALIDATE, as 0192, 0229 and 0230: every existing row passes by construction, and the previous
-- release writes only kinds both CHECKs still accept.
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind" CHECK ("run_usage"."kind" IN ('run', 'title', 'followups', 'eval', 'eval_judge', 'skill_manifest', 'memory_learn', 'memory_embed', 'smart_starters')) NOT VALID;--> statement-breakpoint
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind_shape";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind_shape" CHECK (("run_usage"."kind" IN ('run', 'eval') AND "run_usage"."sandbox_id" IS NOT NULL) OR ("run_usage"."kind" IN ('skill_manifest', 'smart_starters') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NULL) OR ("run_usage"."kind" = 'memory_embed' AND "run_usage"."sandbox_id" IS NULL) OR ("run_usage"."kind" NOT IN ('run', 'eval', 'skill_manifest', 'smart_starters', 'memory_embed') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NOT NULL)) NOT VALID;
--> statement-breakpoint
-- The Smart Starters call is billed to the Workspace alone (spec smart-starters SSD2): its spend is
-- booked on the Workspace's own spend row (user_id = the nil UUID, never a user's id), so team and
-- Site lines count it and no member's line does. Otherwise 0148's body, unchanged. Rolling upgrade:
-- the previous release writes no smart_starters rows (its CHECK refuses them).
CREATE OR REPLACE FUNCTION public.kobe_count_model_spend()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  INSERT INTO "model_spend_daily" ("team_id", "day", "user_id", "cost_usd", "tokens", "calls",
                                   "eval_cost_usd", "eval_tokens")
  SELECT "team_id", ("at" AT TIME ZONE 'UTC')::date,
         CASE WHEN "kind" = 'smart_starters' THEN '00000000-0000-0000-0000-000000000000'::uuid
              ELSE "user_id" END,
         COALESCE(sum("cost_usd"), 0),
         sum("input_tokens"::bigint + "output_tokens" + "cache_read_tokens" + "cache_write_tokens"), count(*),
         COALESCE(sum("cost_usd") FILTER (WHERE "kind" IN ('eval', 'eval_judge')), 0),
         COALESCE(sum("input_tokens"::bigint + "output_tokens" + "cache_read_tokens" + "cache_write_tokens")
                    FILTER (WHERE "kind" IN ('eval', 'eval_judge')), 0)
    FROM "new_rows" GROUP BY 1, 2, 3
  ON CONFLICT ("team_id", "day", "user_id") DO UPDATE
    SET "cost_usd" = "model_spend_daily"."cost_usd" + EXCLUDED."cost_usd",
        "tokens" = "model_spend_daily"."tokens" + EXCLUDED."tokens",
        "calls" = "model_spend_daily"."calls" + EXCLUDED."calls",
        "eval_cost_usd" = "model_spend_daily"."eval_cost_usd" + EXCLUDED."eval_cost_usd",
        "eval_tokens" = "model_spend_daily"."eval_tokens" + EXCLUDED."eval_tokens";
  INSERT INTO "site_model_spend_daily" ("day", "cost_usd", "tokens")
  SELECT ("at" AT TIME ZONE 'UTC')::date, COALESCE(sum("cost_usd"), 0), sum("input_tokens"::bigint + "output_tokens" + "cache_read_tokens" + "cache_write_tokens")
    FROM "new_rows" GROUP BY 1
  ON CONFLICT ("day") DO UPDATE
    SET "cost_usd" = "site_model_spend_daily"."cost_usd" + EXCLUDED."cost_usd",
        "tokens" = "site_model_spend_daily"."tokens" + EXCLUDED."tokens";
  RETURN NULL;
END $function$;

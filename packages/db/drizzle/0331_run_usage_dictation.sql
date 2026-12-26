-- Composer dictation through the Site's transcription model (KOBE-1070). Custom, so db:rebase
-- keeps this SQL as written.
-- 1. run_usage kind `dictation`: a member's own request (no sandbox, no run), like
--    `agent_dry_run`. NOT VALID, no VALIDATE, as 0192, 0229, 0230, 0276, 0290, 0293, 0317 and
--    0322: every existing row passes by construction, and the previous release writes only kinds
--    both CHECKs still accept. Billed like any member call (no change to kobe_count_model_spend).
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind" CHECK ("run_usage"."kind" IN ('run', 'title', 'followups', 'eval', 'eval_judge', 'skill_manifest', 'memory_learn', 'memory_embed', 'smart_starters', 'skill_trigger_test', 'context_starters', 'agent_dry_run', 'orbit', 'dictation')) NOT VALID;--> statement-breakpoint
ALTER TABLE "run_usage" DROP CONSTRAINT "run_usage_kind_shape";--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_kind_shape" CHECK (("run_usage"."kind" IN ('run', 'eval') AND "run_usage"."sandbox_id" IS NOT NULL) OR ("run_usage"."kind" = 'orbit' AND "run_usage"."sandbox_id" IS NOT NULL AND "run_usage"."run_id" IS NULL) OR ("run_usage"."kind" IN ('skill_manifest', 'smart_starters', 'skill_trigger_test', 'context_starters', 'agent_dry_run', 'dictation') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NULL) OR ("run_usage"."kind" = 'memory_embed' AND "run_usage"."sandbox_id" IS NULL) OR ("run_usage"."kind" NOT IN ('run', 'eval', 'orbit', 'skill_manifest', 'smart_starters', 'skill_trigger_test', 'context_starters', 'agent_dry_run', 'memory_embed', 'dictation') AND "run_usage"."sandbox_id" IS NULL AND "run_usage"."run_id" IS NOT NULL)) NOT VALID;--> statement-breakpoint
-- 2. The price history (0296) keeps the per-minute audio price too: a change of it alone appends
--    a row, and every row carries it. Same rights and search_path as before.
CREATE OR REPLACE FUNCTION "public"."kaiju_model_prices_record"() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO model_prices (alias, provider_id, model, retired)
      VALUES (OLD.alias, OLD.provider_id, OLD.model, true);
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.alias <> OLD.alias THEN
      INSERT INTO model_prices (alias, provider_id, model, retired)
        VALUES (OLD.alias, OLD.provider_id, OLD.model, true);
    ELSIF (NEW.provider_id, NEW.model, NEW.input_usd_per_mtok,
      NEW.output_usd_per_mtok, NEW.cache_read_usd_per_mtok, NEW.cache_write_usd_per_mtok,
      NEW.long_prompt_tokens, NEW.long_input_usd_per_mtok, NEW.long_output_usd_per_mtok,
      NEW.long_cache_read_usd_per_mtok, NEW.long_cache_write_usd_per_mtok,
      NEW.usd_per_audio_minute)
    IS NOT DISTINCT FROM (OLD.provider_id, OLD.model, OLD.input_usd_per_mtok,
      OLD.output_usd_per_mtok, OLD.cache_read_usd_per_mtok, OLD.cache_write_usd_per_mtok,
      OLD.long_prompt_tokens, OLD.long_input_usd_per_mtok, OLD.long_output_usd_per_mtok,
      OLD.long_cache_read_usd_per_mtok, OLD.long_cache_write_usd_per_mtok,
      OLD.usd_per_audio_minute) THEN
      RETURN NEW;
    END IF;
  END IF;
  INSERT INTO model_prices (alias, provider_id, model, effective_from, input_usd_per_mtok,
      output_usd_per_mtok, cache_read_usd_per_mtok, cache_write_usd_per_mtok, long_prompt_tokens,
      long_input_usd_per_mtok, long_output_usd_per_mtok, long_cache_read_usd_per_mtok,
      long_cache_write_usd_per_mtok, usd_per_audio_minute)
    VALUES (NEW.alias, NEW.provider_id, NEW.model,
      CASE WHEN EXISTS (SELECT 1 FROM model_prices h WHERE h.alias = NEW.alias)
        THEN clock_timestamp() ELSE '-infinity'::timestamptz END,
      NEW.input_usd_per_mtok,
      NEW.output_usd_per_mtok, NEW.cache_read_usd_per_mtok, NEW.cache_write_usd_per_mtok,
      NEW.long_prompt_tokens, NEW.long_input_usd_per_mtok, NEW.long_output_usd_per_mtok,
      NEW.long_cache_read_usd_per_mtok, NEW.long_cache_write_usd_per_mtok,
      NEW.usd_per_audio_minute);
  RETURN NEW;
END $$;--> statement-breakpoint
-- 3. A transcription model is never a Workspace's chat model: `team_models` refuses one (the
--    catalog is site-wide with no RLS, so the check reads it whatever team is set), and an
--    entry's capability never changes after it was added (so no Workspace's enablement can turn
--    into one). Invoker's rights, search_path pinned.
CREATE FUNCTION "public"."kaiju_team_models_chat_only"() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM model_catalog c
              WHERE c.alias = NEW.alias AND c.capability <> 'chat') THEN
    RAISE EXCEPTION 'only chat models can be enabled in a Workspace'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "team_models_chat_only" BEFORE INSERT OR UPDATE OF "alias" ON "team_models"
  FOR EACH ROW EXECUTE FUNCTION "kaiju_team_models_chat_only"();--> statement-breakpoint
CREATE FUNCTION "public"."kaiju_model_catalog_capability_fixed"() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.capability IS DISTINCT FROM OLD.capability THEN
    RAISE EXCEPTION 'a catalog model''s capability cannot change'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "model_catalog_capability_fixed" BEFORE UPDATE OF "capability" ON "model_catalog"
  FOR EACH ROW EXECUTE FUNCTION "kaiju_model_catalog_capability_fixed"();

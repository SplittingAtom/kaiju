-- KOBE-977 (model token prices, MP-6 and price history): `model_prices` keeps every catalog
-- alias's prices effective-dated. Custom, so db:rebase keeps this SQL as written.
-- 1. A trigger on `model_catalog` appends a row when an alias is added, when its prices, its
--    long-prompt tier or the model it names change, and a `retired` row (no prices) when it is
--    removed or renamed. Invoker's rights (never SECURITY DEFINER), search_path pinned: the app
--    role holds only SELECT and INSERT on `model_prices`, so the history is append-only.
-- 2. An alias's first row applies from the beginning (`-infinity`): a call recorded late, with a
--    start time before the alias existed, is still charged as before this change; every later
--    row applies from the moment of the change (clock_timestamp()).
-- 3. Backfill: one first row per existing alias with its current prices.
-- `model_prices` and `model_price_list` are site-wide (no team data, no RLS), like the catalog.
CREATE FUNCTION "public"."kaiju_model_prices_record"() RETURNS trigger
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
      NEW.long_cache_read_usd_per_mtok, NEW.long_cache_write_usd_per_mtok)
    IS NOT DISTINCT FROM (OLD.provider_id, OLD.model, OLD.input_usd_per_mtok,
      OLD.output_usd_per_mtok, OLD.cache_read_usd_per_mtok, OLD.cache_write_usd_per_mtok,
      OLD.long_prompt_tokens, OLD.long_input_usd_per_mtok, OLD.long_output_usd_per_mtok,
      OLD.long_cache_read_usd_per_mtok, OLD.long_cache_write_usd_per_mtok) THEN
      RETURN NEW;
    END IF;
  END IF;
  INSERT INTO model_prices (alias, provider_id, model, effective_from, input_usd_per_mtok,
      output_usd_per_mtok, cache_read_usd_per_mtok, cache_write_usd_per_mtok, long_prompt_tokens,
      long_input_usd_per_mtok, long_output_usd_per_mtok, long_cache_read_usd_per_mtok,
      long_cache_write_usd_per_mtok)
    VALUES (NEW.alias, NEW.provider_id, NEW.model,
      CASE WHEN EXISTS (SELECT 1 FROM model_prices h WHERE h.alias = NEW.alias)
        THEN clock_timestamp() ELSE '-infinity'::timestamptz END,
      NEW.input_usd_per_mtok,
      NEW.output_usd_per_mtok, NEW.cache_read_usd_per_mtok, NEW.cache_write_usd_per_mtok,
      NEW.long_prompt_tokens, NEW.long_input_usd_per_mtok, NEW.long_output_usd_per_mtok,
      NEW.long_cache_read_usd_per_mtok, NEW.long_cache_write_usd_per_mtok);
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "model_catalog_price_history" AFTER INSERT OR UPDATE OR DELETE ON "model_catalog"
  FOR EACH ROW EXECUTE FUNCTION "kaiju_model_prices_record"();--> statement-breakpoint
INSERT INTO "model_prices" ("alias", "provider_id", "model", "effective_from",
    "input_usd_per_mtok", "output_usd_per_mtok", "cache_read_usd_per_mtok",
    "cache_write_usd_per_mtok")
  SELECT "alias", "provider_id", "model", '-infinity'::timestamptz, "input_usd_per_mtok",
         "output_usd_per_mtok", "cache_read_usd_per_mtok", "cache_write_usd_per_mtok"
    FROM "model_catalog";

ALTER TABLE "model_prices" DROP CONSTRAINT "model_prices_retired";--> statement-breakpoint
ALTER TABLE "model_catalog" ADD COLUMN "usd_per_audio_minute" numeric(14, 6);--> statement-breakpoint
ALTER TABLE "model_catalog" ADD COLUMN "capability" text DEFAULT 'chat' NOT NULL;--> statement-breakpoint
ALTER TABLE "model_prices" ADD COLUMN "usd_per_audio_minute" numeric(14, 6);--> statement-breakpoint
ALTER TABLE "run_usage" ADD COLUMN "audio_ms" integer;--> statement-breakpoint
ALTER TABLE "model_catalog" ADD CONSTRAINT "model_catalog_audio_price" CHECK ("model_catalog"."usd_per_audio_minute" IS NULL OR "model_catalog"."usd_per_audio_minute" BETWEEN 0 AND 100);--> statement-breakpoint
ALTER TABLE "model_catalog" ADD CONSTRAINT "model_catalog_capability" CHECK ("model_catalog"."capability" IN ('chat', 'transcription'));--> statement-breakpoint
ALTER TABLE "model_prices" ADD CONSTRAINT "model_prices_audio_price" CHECK ("model_prices"."usd_per_audio_minute" IS NULL OR "model_prices"."usd_per_audio_minute" BETWEEN 0 AND 100);--> statement-breakpoint
ALTER TABLE "model_prices" ADD CONSTRAINT "model_prices_retired" CHECK (NOT "model_prices"."retired" OR ("model_prices"."input_usd_per_mtok" IS NULL AND "model_prices"."long_prompt_tokens" IS NULL AND "model_prices"."usd_per_audio_minute" IS NULL));--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_audio" CHECK ("run_usage"."audio_ms" IS NULL OR "run_usage"."audio_ms" >= 0);
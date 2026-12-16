CREATE TABLE "model_price_list" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"data" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fetched_by" uuid NOT NULL,
	CONSTRAINT "model_price_list_one" CHECK ("model_price_list"."id" = 1),
	CONSTRAINT "model_price_list_size" CHECK (octet_length("model_price_list"."data"::text) <= 8388608)
);
--> statement-breakpoint
CREATE TABLE "model_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alias" text NOT NULL,
	"provider_id" text NOT NULL,
	"model" text NOT NULL,
	"effective_from" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"input_usd_per_mtok" numeric(14, 6),
	"output_usd_per_mtok" numeric(14, 6),
	"cache_read_usd_per_mtok" numeric(14, 6),
	"cache_write_usd_per_mtok" numeric(14, 6),
	"long_prompt_tokens" integer,
	"long_input_usd_per_mtok" numeric(14, 6),
	"long_output_usd_per_mtok" numeric(14, 6),
	"long_cache_read_usd_per_mtok" numeric(14, 6),
	"long_cache_write_usd_per_mtok" numeric(14, 6),
	"retired" boolean DEFAULT false NOT NULL,
	CONSTRAINT "model_prices_prices" CHECK (("model_prices"."input_usd_per_mtok" IS NULL OR "model_prices"."input_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_prices"."output_usd_per_mtok" IS NULL OR "model_prices"."output_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_prices"."cache_read_usd_per_mtok" IS NULL OR "model_prices"."cache_read_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_prices"."cache_write_usd_per_mtok" IS NULL OR "model_prices"."cache_write_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_prices"."long_input_usd_per_mtok" IS NULL OR "model_prices"."long_input_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_prices"."long_output_usd_per_mtok" IS NULL OR "model_prices"."long_output_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_prices"."long_cache_read_usd_per_mtok" IS NULL OR "model_prices"."long_cache_read_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_prices"."long_cache_write_usd_per_mtok" IS NULL OR "model_prices"."long_cache_write_usd_per_mtok" BETWEEN 0 AND 10000)),
	CONSTRAINT "model_prices_price_set" CHECK (("model_prices"."input_usd_per_mtok" IS NULL) = ("model_prices"."output_usd_per_mtok" IS NULL)
        AND ("model_prices"."input_usd_per_mtok" IS NOT NULL OR ("model_prices"."cache_read_usd_per_mtok" IS NULL AND "model_prices"."cache_write_usd_per_mtok" IS NULL))),
	CONSTRAINT "model_prices_long_prompt" CHECK (("model_prices"."long_prompt_tokens" IS NULL) = ("model_prices"."long_input_usd_per_mtok" IS NULL)
        AND ("model_prices"."long_prompt_tokens" IS NULL) = ("model_prices"."long_output_usd_per_mtok" IS NULL)
        AND ("model_prices"."long_prompt_tokens" IS NULL OR ("model_prices"."input_usd_per_mtok" IS NOT NULL
          AND "model_prices"."long_prompt_tokens" BETWEEN 1024 AND 10000000))
        AND ("model_prices"."long_prompt_tokens" IS NOT NULL OR ("model_prices"."long_cache_read_usd_per_mtok" IS NULL AND "model_prices"."long_cache_write_usd_per_mtok" IS NULL))),
	CONSTRAINT "model_prices_retired" CHECK (NOT "model_prices"."retired" OR ("model_prices"."input_usd_per_mtok" IS NULL AND "model_prices"."long_prompt_tokens" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "model_catalog" DROP CONSTRAINT "model_catalog_prices";--> statement-breakpoint
ALTER TABLE "model_catalog" ADD COLUMN "long_prompt_tokens" integer;--> statement-breakpoint
ALTER TABLE "model_catalog" ADD COLUMN "long_input_usd_per_mtok" numeric(14, 6);--> statement-breakpoint
ALTER TABLE "model_catalog" ADD COLUMN "long_output_usd_per_mtok" numeric(14, 6);--> statement-breakpoint
ALTER TABLE "model_catalog" ADD COLUMN "long_cache_read_usd_per_mtok" numeric(14, 6);--> statement-breakpoint
ALTER TABLE "model_catalog" ADD COLUMN "long_cache_write_usd_per_mtok" numeric(14, 6);--> statement-breakpoint
ALTER TABLE "run_usage" ADD COLUMN "price_id" uuid;--> statement-breakpoint
ALTER TABLE "model_price_list" ADD CONSTRAINT "model_price_list_fetched_by_users_id_fk" FOREIGN KEY ("fetched_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "model_prices_alias_idx" ON "model_prices" USING btree ("alias","effective_from");--> statement-breakpoint
ALTER TABLE "model_catalog" ADD CONSTRAINT "model_catalog_long_prompt" CHECK (("model_catalog"."long_prompt_tokens" IS NULL) = ("model_catalog"."long_input_usd_per_mtok" IS NULL)
        AND ("model_catalog"."long_prompt_tokens" IS NULL) = ("model_catalog"."long_output_usd_per_mtok" IS NULL)
        AND ("model_catalog"."long_prompt_tokens" IS NULL OR ("model_catalog"."input_usd_per_mtok" IS NOT NULL
          AND "model_catalog"."long_prompt_tokens" BETWEEN 1024 AND 10000000))
        AND ("model_catalog"."long_prompt_tokens" IS NOT NULL OR ("model_catalog"."long_cache_read_usd_per_mtok" IS NULL AND "model_catalog"."long_cache_write_usd_per_mtok" IS NULL)));--> statement-breakpoint
ALTER TABLE "model_catalog" ADD CONSTRAINT "model_catalog_prices" CHECK (("model_catalog"."input_usd_per_mtok" IS NULL OR "model_catalog"."input_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_catalog"."output_usd_per_mtok" IS NULL OR "model_catalog"."output_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_catalog"."cache_read_usd_per_mtok" IS NULL OR "model_catalog"."cache_read_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_catalog"."cache_write_usd_per_mtok" IS NULL OR "model_catalog"."cache_write_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_catalog"."long_input_usd_per_mtok" IS NULL OR "model_catalog"."long_input_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_catalog"."long_output_usd_per_mtok" IS NULL OR "model_catalog"."long_output_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_catalog"."long_cache_read_usd_per_mtok" IS NULL OR "model_catalog"."long_cache_read_usd_per_mtok" BETWEEN 0 AND 10000) AND ("model_catalog"."long_cache_write_usd_per_mtok" IS NULL OR "model_catalog"."long_cache_write_usd_per_mtok" BETWEEN 0 AND 10000));
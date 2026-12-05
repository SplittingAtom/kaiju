CREATE TABLE "model_logos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_id" text,
	"alias" text,
	"bundled" text,
	"bytes" "bytea",
	"content_type" text,
	"sha256" text,
	"byte_size" integer,
	"width" integer,
	"height" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "model_logos_target" CHECK (num_nonnulls("model_logos"."provider_id", "model_logos"."alias") = 1),
	CONSTRAINT "model_logos_kind" CHECK (CASE WHEN "model_logos"."bundled" IS NOT NULL THEN num_nulls("model_logos"."bytes", "model_logos"."content_type", "model_logos"."sha256", "model_logos"."byte_size", "model_logos"."width", "model_logos"."height") = 6
        ELSE num_nonnulls("model_logos"."bytes", "model_logos"."content_type", "model_logos"."sha256", "model_logos"."byte_size") = 4 END),
	CONSTRAINT "model_logos_bundled" CHECK ("model_logos"."bundled" ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
	CONSTRAINT "model_logos_sha256" CHECK ("model_logos"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "model_logos_size" CHECK ("model_logos"."byte_size" = octet_length("model_logos"."bytes") AND "model_logos"."byte_size" > 0 AND "model_logos"."byte_size" <= 262144),
	CONSTRAINT "model_logos_dimensions" CHECK (("model_logos"."width" IS NULL OR "model_logos"."width" BETWEEN 1 AND 512) AND ("model_logos"."height" IS NULL OR "model_logos"."height" BETWEEN 1 AND 512)),
	CONSTRAINT "model_logos_content_type" CHECK ("model_logos"."content_type" IN ('image/png', 'image/svg+xml'))
);
--> statement-breakpoint
ALTER TABLE "model_logos" ADD CONSTRAINT "model_logos_provider_id_model_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."model_providers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_logos" ADD CONSTRAINT "model_logos_alias_model_catalog_alias_fk" FOREIGN KEY ("alias") REFERENCES "public"."model_catalog"("alias") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_logos" ADD CONSTRAINT "model_logos_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "model_logos_provider_unique" ON "model_logos" USING btree ("provider_id");--> statement-breakpoint
CREATE UNIQUE INDEX "model_logos_alias_unique" ON "model_logos" USING btree ("alias");
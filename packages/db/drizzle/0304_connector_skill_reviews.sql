ALTER TYPE "public"."registry_publisher" ADD VALUE 'connector';--> statement-breakpoint
CREATE TABLE "connector_skill_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connector_skill_id" uuid NOT NULL,
	"manifest_hash" text NOT NULL,
	"files" jsonb NOT NULL,
	"package_hash" text NOT NULL,
	"package_storage_key" text NOT NULL,
	"package_size_bytes" integer NOT NULL,
	"scan" jsonb,
	"verdict" "scan_verdict",
	"fetched_by" uuid,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"scanned_at" timestamp with time zone,
	CONSTRAINT "connector_skill_reviews_manifest" UNIQUE("connector_skill_id","manifest_hash"),
	CONSTRAINT "connector_skill_reviews_hash" CHECK ("connector_skill_reviews"."manifest_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "connector_skill_reviews_package_hash" CHECK ("connector_skill_reviews"."package_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "connector_skill_reviews_files" CHECK (jsonb_typeof("connector_skill_reviews"."files") = 'array'),
	CONSTRAINT "connector_skill_reviews_size" CHECK ("connector_skill_reviews"."package_size_bytes" > 0),
	CONSTRAINT "connector_skill_reviews_scan" CHECK (("connector_skill_reviews"."scan" IS NULL) = ("connector_skill_reviews"."verdict" IS NULL) AND ("connector_skill_reviews"."scan" IS NULL) = ("connector_skill_reviews"."scanned_at" IS NULL)
        AND ("connector_skill_reviews"."scan" IS NULL OR jsonb_typeof("connector_skill_reviews"."scan") = 'object'))
);
--> statement-breakpoint
ALTER TABLE "registry_versions" DROP CONSTRAINT "registry_versions_approval";--> statement-breakpoint
ALTER TABLE "registry_skills" ADD COLUMN "connector_id" uuid;--> statement-breakpoint
ALTER TABLE "connector_skills" ADD COLUMN "rejected_hash" text;--> statement-breakpoint
ALTER TABLE "connector_skill_reviews" ADD CONSTRAINT "connector_skill_reviews_connector_skill_id_connector_skills_id_fk" FOREIGN KEY ("connector_skill_id") REFERENCES "public"."connector_skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_skill_reviews" ADD CONSTRAINT "connector_skill_reviews_fetched_by_users_id_fk" FOREIGN KEY ("fetched_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connector_skill_reviews_fetched_by_idx" ON "connector_skill_reviews" USING btree ("fetched_by");--> statement-breakpoint
ALTER TABLE "registry_skills" ADD CONSTRAINT "registry_skills_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "registry_skills_connector_idx" ON "registry_skills" USING btree ("connector_id");--> statement-breakpoint
ALTER TABLE "registry_skills" ADD CONSTRAINT "registry_skills_connector" CHECK ("registry_skills"."connector_id" IS NULL OR "registry_skills"."publisher"::text = 'connector');--> statement-breakpoint
ALTER TABLE "registry_versions" ADD CONSTRAINT "registry_versions_connector_publisher" CHECK ("registry_versions"."publisher"::text <> 'connector' OR ("registry_versions"."submitted_by" IS NOT NULL AND "registry_versions"."reviewed_by" IS NULL
        AND "registry_versions"."claimed_by" IS NULL AND NOT "registry_versions"."self_approved" AND "registry_versions"."runtime_storage_key" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "registry_versions" ADD CONSTRAINT "registry_versions_approval" CHECK (("registry_versions"."state" IN ('approved', 'deprecated', 'withdrawn', 'revoked'))
        = ("registry_versions"."approved_at" IS NOT NULL AND ("registry_versions"."reviewed_by" IS NOT NULL OR "registry_versions"."publisher"::text IN ('kaiju', 'site', 'connector'))));--> statement-breakpoint
ALTER TABLE "connector_skills" ADD CONSTRAINT "connector_skills_rejected" CHECK (("connector_skills"."rejected_hash" IS NULL OR "connector_skills"."rejected_hash" ~ '^[0-9a-f]{64}$') AND ("connector_skills"."state" <> 'rejected' OR "connector_skills"."rejected_hash" IS NOT NULL));
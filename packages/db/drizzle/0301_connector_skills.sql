CREATE TABLE "connector_skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connector_id" uuid NOT NULL,
	"uri" text NOT NULL,
	"name" text NOT NULL,
	"frontmatter" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"manifest" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"manifest_hash" text,
	"state" text DEFAULT 'proposed' NOT NULL,
	"proposed" jsonb,
	"approved_version_id" uuid,
	"declined_reason" text,
	"pinned_by" uuid,
	"listed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connector_skills_connector_uri" UNIQUE("connector_id","uri"),
	CONSTRAINT "connector_skills_uri" CHECK (char_length("connector_skills"."uri") <= 2048 AND "connector_skills"."uri" ~ '^[a-z][a-z0-9+.-]*://[!-~]+/SKILL[.]md$'),
	CONSTRAINT "connector_skills_name" CHECK (char_length("connector_skills"."name") BETWEEN 1 AND 128),
	CONSTRAINT "connector_skills_state" CHECK ("connector_skills"."state" IN ('proposed', 'approved', 'drifted', 'declined', 'rejected', 'gone')),
	CONSTRAINT "connector_skills_manifest_hash" CHECK (("connector_skills"."manifest_hash" IS NULL AND "connector_skills"."state" IN ('declined', 'gone')) OR "connector_skills"."manifest_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "connector_skills_frontmatter" CHECK (jsonb_typeof("connector_skills"."frontmatter") = 'object' AND octet_length("connector_skills"."frontmatter"::text) <= 131072),
	CONSTRAINT "connector_skills_manifest" CHECK (jsonb_typeof("connector_skills"."manifest") = 'array'),
	CONSTRAINT "connector_skills_approved" CHECK ("connector_skills"."state" NOT IN ('approved', 'drifted') OR "connector_skills"."approved_version_id" IS NOT NULL),
	CONSTRAINT "connector_skills_proposed" CHECK (("connector_skills"."proposed" IS NULL) = ("connector_skills"."state" <> 'drifted') AND ("connector_skills"."proposed" IS NULL OR jsonb_typeof("connector_skills"."proposed") = 'object')),
	CONSTRAINT "connector_skills_declined" CHECK (("connector_skills"."state" = 'declined') = ("connector_skills"."declined_reason" IS NOT NULL) AND ("connector_skills"."declined_reason" IS NULL OR "connector_skills"."declined_reason" ~ '^[a-z_]{1,32}$'))
);
--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "skills_skipped" text;--> statement-breakpoint
ALTER TABLE "connector_skills" ADD CONSTRAINT "connector_skills_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_skills" ADD CONSTRAINT "connector_skills_approved_version_id_registry_versions_id_fk" FOREIGN KEY ("approved_version_id") REFERENCES "public"."registry_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_skills" ADD CONSTRAINT "connector_skills_pinned_by_users_id_fk" FOREIGN KEY ("pinned_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connector_skills_approved_version_idx" ON "connector_skills" USING btree ("approved_version_id");--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_skills_skipped" CHECK ("connectors"."skills_skipped" IS NULL OR "connectors"."skills_skipped" ~ '^[a-z_]{1,32}$');
CREATE TABLE "connector_prompts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connector_id" uuid NOT NULL,
	"name" text NOT NULL,
	"definition" jsonb NOT NULL,
	"pinned_hash" text NOT NULL,
	"state" text DEFAULT 'proposed' NOT NULL,
	"proposed" jsonb,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"listed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connector_prompts_connector_name" UNIQUE("connector_id","name"),
	CONSTRAINT "connector_prompts_name" CHECK (char_length("connector_prompts"."name") BETWEEN 1 AND 128 AND "connector_prompts"."name" ~ '^[!-~]+$'),
	CONSTRAINT "connector_prompts_definition" CHECK (jsonb_typeof("connector_prompts"."definition") = 'object' AND octet_length("connector_prompts"."definition"::text) <= 262144),
	CONSTRAINT "connector_prompts_pinned_hash" CHECK ("connector_prompts"."pinned_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "connector_prompts_state" CHECK ("connector_prompts"."state" IN ('proposed', 'approved', 'drifted', 'rejected')),
	CONSTRAINT "connector_prompts_proposed" CHECK (("connector_prompts"."proposed" IS NULL) = ("connector_prompts"."state" <> 'drifted') AND ("connector_prompts"."proposed" IS NULL OR jsonb_typeof("connector_prompts"."proposed") = 'object')),
	CONSTRAINT "connector_prompts_reviewed" CHECK ("connector_prompts"."state" NOT IN ('approved', 'drifted', 'rejected') OR "connector_prompts"."reviewed_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "prompts_skipped" text;--> statement-breakpoint
ALTER TABLE "team_connectors" ADD COLUMN "enabled_prompts" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "connector_prompts" ADD CONSTRAINT "connector_prompts_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_prompts" ADD CONSTRAINT "connector_prompts_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_prompts_skipped" CHECK ("connectors"."prompts_skipped" IS NULL OR "connectors"."prompts_skipped" ~ '^[a-z_]{1,32}$');--> statement-breakpoint
ALTER TABLE "team_connectors" ADD CONSTRAINT "team_connectors_enabled_prompts" CHECK (cardinality("team_connectors"."enabled_prompts") <= 200);
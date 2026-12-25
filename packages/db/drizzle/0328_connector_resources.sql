CREATE TABLE "connector_resource_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connector_id" uuid NOT NULL,
	"uri_template" text NOT NULL,
	"definition" jsonb NOT NULL,
	"pinned_hash" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"proposed" jsonb,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"listed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connector_resource_templates_connector_uri" UNIQUE("connector_id","uri_template"),
	CONSTRAINT "connector_resource_templates_uri" CHECK (octet_length("connector_resource_templates"."uri_template") BETWEEN 1 AND 2048 AND "connector_resource_templates"."uri_template" !~ '[[:cntrl:]]' AND lower("connector_resource_templates"."uri_template") NOT LIKE 'ui:%'),
	CONSTRAINT "connector_resource_templates_definition" CHECK (jsonb_typeof("connector_resource_templates"."definition") = 'object' AND octet_length("connector_resource_templates"."definition"::text) <= 32768),
	CONSTRAINT "connector_resource_templates_pinned_hash" CHECK ("connector_resource_templates"."pinned_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "connector_resource_templates_state" CHECK ("connector_resource_templates"."state" IN ('pending', 'approved', 'disabled')),
	CONSTRAINT "connector_resource_templates_proposed" CHECK ("connector_resource_templates"."proposed" IS NULL OR ("connector_resource_templates"."state" = 'disabled' AND jsonb_typeof("connector_resource_templates"."proposed") = 'object' AND octet_length("connector_resource_templates"."proposed"::text) <= 32768)),
	CONSTRAINT "connector_resource_templates_approved" CHECK ("connector_resource_templates"."state" <> 'approved' OR "connector_resource_templates"."approved_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "resources_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "resources_listed" integer;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "resources_skipped" text;--> statement-breakpoint
ALTER TABLE "team_connectors" ADD COLUMN "resources_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "connector_resource_templates" ADD CONSTRAINT "connector_resource_templates_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_resource_templates" ADD CONSTRAINT "connector_resource_templates_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_resources_listed" CHECK ("connectors"."resources_listed" IS NULL OR "connectors"."resources_listed" >= 0);--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_resources_skipped" CHECK ("connectors"."resources_skipped" IS NULL OR "connectors"."resources_skipped" ~ '^[a-z_]{1,32}$');
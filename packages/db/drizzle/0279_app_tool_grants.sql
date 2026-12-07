CREATE TABLE "app_tool_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"template_uri" text NOT NULL,
	"tool_name" text NOT NULL,
	"input_schema_sha256" text NOT NULL,
	"annotations" jsonb NOT NULL,
	"template_pinned_hash" text NOT NULL,
	"granted_by" uuid,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_tool_grants_template_uri" CHECK (char_length("app_tool_grants"."template_uri") <= 2048 AND "app_tool_grants"."template_uri" ~ '^ui://[!-~]+$'),
	CONSTRAINT "app_tool_grants_tool_name" CHECK ("app_tool_grants"."tool_name" ~ '^[A-Za-z0-9_.-]{1,128}$'),
	CONSTRAINT "app_tool_grants_input_schema_sha256" CHECK ("app_tool_grants"."input_schema_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "app_tool_grants_template_pinned_hash" CHECK ("app_tool_grants"."template_pinned_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "app_tool_grants_annotations" CHECK (jsonb_typeof("app_tool_grants"."annotations") = 'object' AND octet_length("app_tool_grants"."annotations"::text) <= 4096)
);
--> statement-breakpoint
ALTER TABLE "app_tool_grants" ADD CONSTRAINT "app_tool_grants_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_tool_grants" ADD CONSTRAINT "app_tool_grants_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_tool_grants" ADD CONSTRAINT "app_tool_grants_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_tool_grants" ADD CONSTRAINT "app_tool_grants_team_connector_fk" FOREIGN KEY ("team_id","connector_id") REFERENCES "public"."team_connectors"("team_id","connector_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_tool_grants" ADD CONSTRAINT "app_tool_grants_template_fk" FOREIGN KEY ("connector_id","template_uri") REFERENCES "public"."connector_ui_resources"("connector_id","uri") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_tool_grants_key" ON "app_tool_grants" USING btree ("team_id","connector_id","template_uri","tool_name");
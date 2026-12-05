CREATE TABLE "smart_starter_opt_outs" (
	"team_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "smart_starter_opt_outs_team_id_user_id_pk" PRIMARY KEY("team_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "smart_starter_resources" (
	"team_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"project_id" uuid,
	"path" text,
	"connector_id" uuid,
	"item" text,
	"use_count" integer NOT NULL,
	"member_count" integer NOT NULL,
	"last_used_at" timestamp with time zone NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "smart_starter_resources_team_id_id_pk" PRIMARY KEY("team_id","id"),
	CONSTRAINT "smart_starter_resources_uniq" UNIQUE NULLS NOT DISTINCT("team_id","kind","project_id","path","connector_id","item"),
	CONSTRAINT "smart_starter_resources_kind" CHECK ("smart_starter_resources"."kind" IN ('project', 'project_file', 'connector')),
	CONSTRAINT "smart_starter_resources_ref" CHECK (("smart_starter_resources"."kind" = 'project' AND "smart_starter_resources"."project_id" IS NOT NULL AND "smart_starter_resources"."path" IS NULL AND "smart_starter_resources"."connector_id" IS NULL AND "smart_starter_resources"."item" IS NULL)
       OR ("smart_starter_resources"."kind" = 'project_file' AND "smart_starter_resources"."project_id" IS NOT NULL AND "smart_starter_resources"."path" IS NOT NULL AND "smart_starter_resources"."connector_id" IS NULL AND "smart_starter_resources"."item" IS NULL)
       OR ("smart_starter_resources"."kind" = 'connector' AND "smart_starter_resources"."connector_id" IS NOT NULL AND "smart_starter_resources"."project_id" IS NULL AND "smart_starter_resources"."path" IS NULL)),
	CONSTRAINT "smart_starter_resources_path" CHECK ("smart_starter_resources"."path" IS NULL OR (octet_length("smart_starter_resources"."path") BETWEEN 1 AND 1024 AND "smart_starter_resources"."path" !~ '(^/|^\.\./|/\.\./|/\.\.$|^\.\.$|//)')),
	CONSTRAINT "smart_starter_resources_item" CHECK ("smart_starter_resources"."item" IS NULL OR char_length("smart_starter_resources"."item") BETWEEN 1 AND 200),
	CONSTRAINT "smart_starter_resources_counts" CHECK ("smart_starter_resources"."member_count" >= 3 AND "smart_starter_resources"."use_count" >= "smart_starter_resources"."member_count")
);
--> statement-breakpoint
CREATE TABLE "smart_starters" (
	"team_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"origin" text NOT NULL,
	"label" text NOT NULL,
	"prompt" text NOT NULL,
	"member_count" integer,
	"pinned" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"hidden_at" timestamp with time zone,
	"hidden_by" uuid,
	"generated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "smart_starters_team_id_id_pk" PRIMARY KEY("team_id","id"),
	CONSTRAINT "smart_starters_origin" CHECK ("smart_starters"."origin" IN ('generated', 'admin')),
	CONSTRAINT "smart_starters_text" CHECK (char_length("smart_starters"."label") BETWEEN 1 AND 80 AND char_length("smart_starters"."prompt") BETWEEN 1 AND 500),
	CONSTRAINT "smart_starters_generated" CHECK ("smart_starters"."origin" <> 'generated' OR ("smart_starters"."member_count" >= 3 AND "smart_starters"."generated_at" IS NOT NULL AND "smart_starters"."created_by" IS NULL)),
	CONSTRAINT "smart_starters_admin" CHECK ("smart_starters"."origin" <> 'admin' OR ("smart_starters"."member_count" IS NULL AND "smart_starters"."generated_at" IS NULL AND "smart_starters"."created_by" IS NOT NULL AND "smart_starters"."pinned" AND "smart_starters"."hidden_at" IS NULL)),
	CONSTRAINT "smart_starters_hidden" CHECK (("smart_starters"."hidden_at" IS NULL) = ("smart_starters"."hidden_by" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "smart_starter_opt_outs" ADD CONSTRAINT "smart_starter_opt_outs_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_starter_opt_outs" ADD CONSTRAINT "smart_starter_opt_outs_member_fk" FOREIGN KEY ("team_id","user_id") REFERENCES "public"."team_members"("team_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_starter_resources" ADD CONSTRAINT "smart_starter_resources_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_starter_resources" ADD CONSTRAINT "smart_starter_resources_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_starter_resources" ADD CONSTRAINT "smart_starter_resources_project_fk" FOREIGN KEY ("team_id","project_id") REFERENCES "public"."projects"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_starters" ADD CONSTRAINT "smart_starters_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_starters" ADD CONSTRAINT "smart_starters_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_starters" ADD CONSTRAINT "smart_starters_hidden_by_users_id_fk" FOREIGN KEY ("hidden_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "smart_starter_resources_computed_idx" ON "smart_starter_resources" USING btree ("team_id","computed_at");--> statement-breakpoint
CREATE INDEX "smart_starters_team_origin_idx" ON "smart_starters" USING btree ("team_id","origin","generated_at");
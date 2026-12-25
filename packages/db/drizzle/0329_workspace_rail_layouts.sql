CREATE TABLE "workspace_rail_layouts" (
	"team_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"layout" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_rail_layouts_team_id_user_id_pk" PRIMARY KEY("team_id","user_id"),
	CONSTRAINT "workspace_rail_layouts_layout" CHECK (jsonb_typeof("workspace_rail_layouts"."layout") = 'object' AND octet_length("workspace_rail_layouts"."layout"::text) <= 4096)
);
--> statement-breakpoint
ALTER TABLE "workspace_rail_layouts" ADD CONSTRAINT "workspace_rail_layouts_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_rail_layouts" ADD CONSTRAINT "workspace_rail_layouts_member_fk" FOREIGN KEY ("team_id","user_id") REFERENCES "public"."team_members"("team_id","user_id") ON DELETE cascade ON UPDATE no action;
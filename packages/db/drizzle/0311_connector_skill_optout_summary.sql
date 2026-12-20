CREATE TABLE "connector_skill_optout_summary" (
	"skill_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"workspace_name" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connector_skill_optout_summary_skill_id_team_id_pk" PRIMARY KEY("skill_id","team_id")
);
--> statement-breakpoint
ALTER TABLE "connector_skill_optout_summary" ADD CONSTRAINT "connector_skill_optout_summary_skill_id_registry_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."registry_skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_skill_optout_summary" ADD CONSTRAINT "connector_skill_optout_summary_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_skill_optout_summary" ADD CONSTRAINT "connector_skill_optout_summary_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connector_skill_optout_summary_team_idx" ON "connector_skill_optout_summary" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "connector_skill_optout_summary_connector_idx" ON "connector_skill_optout_summary" USING btree ("connector_id","team_id");
CREATE TABLE "folder_visits" (
	"team_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"folder_id" uuid NOT NULL,
	"seen_seq" integer NOT NULL,
	"opened_seq" integer NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "folder_visits_team_id_user_id_folder_id_pk" PRIMARY KEY("team_id","user_id","folder_id"),
	CONSTRAINT "folder_visits_seqs" CHECK ("folder_visits"."seen_seq" >= 0 AND "folder_visits"."opened_seq" >= "folder_visits"."seen_seq")
);
--> statement-breakpoint
ALTER TABLE "project_commits" ADD COLUMN "agent_name" text;--> statement-breakpoint
ALTER TABLE "project_commits" ADD COLUMN "by_schedule" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "folder_visits" ADD CONSTRAINT "folder_visits_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_visits" ADD CONSTRAINT "folder_visits_member_fk" FOREIGN KEY ("team_id","user_id") REFERENCES "public"."team_members"("team_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_visits" ADD CONSTRAINT "folder_visits_folder_fk" FOREIGN KEY ("team_id","folder_id") REFERENCES "public"."projects"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "folder_visits_folder_idx" ON "folder_visits" USING btree ("team_id","folder_id");--> statement-breakpoint
ALTER TABLE "project_commits" ADD CONSTRAINT "project_commits_agent" CHECK ("project_commits"."author_kind" = 'agent' OR ("project_commits"."agent_name" IS NULL AND NOT "project_commits"."by_schedule"));--> statement-breakpoint
ALTER TABLE "project_commits" ADD CONSTRAINT "project_commits_agent_name" CHECK (char_length("project_commits"."agent_name") BETWEEN 1 AND 200);
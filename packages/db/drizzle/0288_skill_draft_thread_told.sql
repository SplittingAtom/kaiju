CREATE TABLE "skill_draft_thread_told" (
	"team_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"told_rev" integer NOT NULL,
	"told_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_draft_thread_told_team_id_draft_id_thread_id_pk" PRIMARY KEY("team_id","draft_id","thread_id"),
	CONSTRAINT "skill_draft_thread_told_rev" CHECK ("skill_draft_thread_told"."told_rev" >= 0)
);
--> statement-breakpoint
ALTER TABLE "skill_draft_thread_told" ADD CONSTRAINT "skill_draft_thread_told_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_draft_thread_told" ADD CONSTRAINT "skill_draft_thread_told_draft_fk" FOREIGN KEY ("team_id","draft_id") REFERENCES "public"."skill_drafts"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_draft_thread_told" ADD CONSTRAINT "skill_draft_thread_told_thread_fk" FOREIGN KEY ("team_id","thread_id") REFERENCES "public"."threads"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "skill_draft_thread_told_thread_idx" ON "skill_draft_thread_told" USING btree ("team_id","thread_id");
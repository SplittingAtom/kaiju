CREATE TABLE "skill_draft_blobs" (
	"team_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"text_content" text,
	"bytes" "bytea",
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_draft_blobs_team_id_draft_id_sha256_pk" PRIMARY KEY("team_id","draft_id","sha256"),
	CONSTRAINT "skill_draft_blobs_sha256" CHECK ("skill_draft_blobs"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "skill_draft_blobs_one_content" CHECK (("skill_draft_blobs"."text_content" IS NULL) <> ("skill_draft_blobs"."bytes" IS NULL)),
	CONSTRAINT "skill_draft_blobs_size" CHECK ("skill_draft_blobs"."size" = COALESCE(octet_length("skill_draft_blobs"."text_content"), octet_length("skill_draft_blobs"."bytes")) AND "skill_draft_blobs"."size" <= 5242880)
);
--> statement-breakpoint
CREATE TABLE "skill_draft_queued_edits" (
	"team_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"path" text NOT NULL,
	"sha256" text,
	"author_user_id" uuid NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_draft_queued_edits_team_id_draft_id_path_pk" PRIMARY KEY("team_id","draft_id","path"),
	CONSTRAINT "skill_draft_queued_edits_path_size" CHECK (octet_length("skill_draft_queued_edits"."path") BETWEEN 1 AND 240),
	CONSTRAINT "skill_draft_queued_edits_sha256" CHECK ("skill_draft_queued_edits"."sha256" IS NULL OR "skill_draft_queued_edits"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "skill_draft_revisions" (
	"team_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"rev" integer NOT NULL,
	"author_kind" text NOT NULL,
	"author_user_id" uuid NOT NULL,
	"run_id" uuid,
	"summary" text NOT NULL,
	"files" jsonb NOT NULL,
	"restored_from" integer,
	"squashed" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_draft_revisions_team_id_draft_id_rev_pk" PRIMARY KEY("team_id","draft_id","rev"),
	CONSTRAINT "skill_draft_revisions_rev_positive" CHECK ("skill_draft_revisions"."rev" > 0),
	CONSTRAINT "skill_draft_revisions_author" CHECK ("skill_draft_revisions"."author_kind" IN ('member', 'agent') AND ("skill_draft_revisions"."author_kind" = 'agent') = ("skill_draft_revisions"."run_id" IS NOT NULL)),
	CONSTRAINT "skill_draft_revisions_summary" CHECK (char_length("skill_draft_revisions"."summary") BETWEEN 1 AND 200),
	CONSTRAINT "skill_draft_revisions_files" CHECK (jsonb_typeof("skill_draft_revisions"."files") = 'array' AND jsonb_array_length("skill_draft_revisions"."files") <= 200 AND octet_length("skill_draft_revisions"."files"::text) <= 73600),
	CONSTRAINT "skill_draft_revisions_squashed" CHECK ("skill_draft_revisions"."squashed" >= 0),
	CONSTRAINT "skill_draft_revisions_restored_from" CHECK ("skill_draft_revisions"."restored_from" IS NULL OR ("skill_draft_revisions"."restored_from" > 0 AND "skill_draft_revisions"."restored_from" < "skill_draft_revisions"."rev"))
);
--> statement-breakpoint
ALTER TABLE "skill_drafts" ADD COLUMN "agent_run_id" uuid;--> statement-breakpoint
ALTER TABLE "skill_drafts" ADD COLUMN "agent_told_rev" integer;--> statement-breakpoint
ALTER TABLE "skill_drafts" ADD COLUMN "agent_files" jsonb;--> statement-breakpoint
ALTER TABLE "skill_draft_blobs" ADD CONSTRAINT "skill_draft_blobs_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_draft_blobs" ADD CONSTRAINT "skill_draft_blobs_draft_fk" FOREIGN KEY ("team_id","draft_id") REFERENCES "public"."skill_drafts"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_draft_queued_edits" ADD CONSTRAINT "skill_draft_queued_edits_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_draft_queued_edits" ADD CONSTRAINT "skill_draft_queued_edits_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_draft_queued_edits" ADD CONSTRAINT "skill_draft_queued_edits_draft_fk" FOREIGN KEY ("team_id","draft_id") REFERENCES "public"."skill_drafts"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_draft_queued_edits" ADD CONSTRAINT "skill_draft_queued_edits_blob_fk" FOREIGN KEY ("team_id","draft_id","sha256") REFERENCES "public"."skill_draft_blobs"("team_id","draft_id","sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_draft_revisions" ADD CONSTRAINT "skill_draft_revisions_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_draft_revisions" ADD CONSTRAINT "skill_draft_revisions_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_draft_revisions" ADD CONSTRAINT "skill_draft_revisions_draft_fk" FOREIGN KEY ("team_id","draft_id") REFERENCES "public"."skill_drafts"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "skill_draft_queued_edits_author_idx" ON "skill_draft_queued_edits" USING btree ("team_id","author_user_id");--> statement-breakpoint
CREATE INDEX "skill_draft_revisions_author_idx" ON "skill_draft_revisions" USING btree ("team_id","author_user_id");--> statement-breakpoint
CREATE INDEX "skill_drafts_agent_run_idx" ON "skill_drafts" USING btree ("team_id","agent_run_id") WHERE "skill_drafts"."agent_run_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_drafts" ADD CONSTRAINT "skill_drafts_agent_files" CHECK ("skill_drafts"."agent_files" IS NULL OR (jsonb_typeof("skill_drafts"."agent_files") = 'array' AND jsonb_array_length("skill_drafts"."agent_files") <= 200 AND octet_length("skill_drafts"."agent_files"::text) <= 73600));
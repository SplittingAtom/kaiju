CREATE TABLE "agent_draft_thread_told" (
	"team_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"told_rev" integer NOT NULL,
	"told_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_draft_thread_told_team_id_agent_id_thread_id_pk" PRIMARY KEY("team_id","agent_id","thread_id"),
	CONSTRAINT "agent_draft_thread_told_rev" CHECK ("agent_draft_thread_told"."told_rev" >= 0)
);
--> statement-breakpoint
CREATE TABLE "site_agent_draft_blobs" (
	"agent_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"text_content" text NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_agent_draft_blobs_agent_id_sha256_pk" PRIMARY KEY("agent_id","sha256"),
	CONSTRAINT "site_agent_draft_blobs_sha256" CHECK ("site_agent_draft_blobs"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "site_agent_draft_blobs_size" CHECK ("site_agent_draft_blobs"."size" = octet_length("site_agent_draft_blobs"."text_content") AND "site_agent_draft_blobs"."size" <= 102400)
);
--> statement-breakpoint
CREATE TABLE "site_agent_draft_held_changes" (
	"agent_id" uuid NOT NULL,
	"field" text NOT NULL,
	"kind" text NOT NULL,
	"value" jsonb,
	"value_sha256" text,
	"author_user_id" uuid NOT NULL,
	"run_id" uuid,
	"classification" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_agent_draft_held_changes_agent_id_field_kind_pk" PRIMARY KEY("agent_id","field","kind"),
	CONSTRAINT "site_agent_draft_held_changes_kind" CHECK ("site_agent_draft_held_changes"."kind" IN ('queued', 'widening')),
	CONSTRAINT "site_agent_draft_held_changes_field" CHECK ("site_agent_draft_held_changes"."field" IN ('name', 'role', 'description', 'icon', 'model', 'skills', 'connectors', 'tools.allow', 'tools.deny', 'approval_mode', 'starters', 'prompt', 'memory')),
	CONSTRAINT "site_agent_draft_held_changes_widening" CHECK (("site_agent_draft_held_changes"."kind" = 'widening') = ("site_agent_draft_held_changes"."run_id" IS NOT NULL) AND ("site_agent_draft_held_changes"."kind" = 'widening') = ("site_agent_draft_held_changes"."classification" IS NOT NULL) AND (NOT ("site_agent_draft_held_changes"."kind" = 'widening') OR "site_agent_draft_held_changes"."field" IN ('tools.allow', 'tools.deny', 'connectors', 'approval_mode', 'memory'))),
	CONSTRAINT "site_agent_draft_held_changes_value" CHECK (CASE WHEN "site_agent_draft_held_changes"."field" = 'prompt' THEN "site_agent_draft_held_changes"."value" IS NULL AND "site_agent_draft_held_changes"."value_sha256" ~ '^[0-9a-f]{64}$' ELSE "site_agent_draft_held_changes"."value_sha256" IS NULL AND ("site_agent_draft_held_changes"."value" IS NULL OR octet_length("site_agent_draft_held_changes"."value"::text) <= 32768) END),
	CONSTRAINT "site_agent_draft_held_changes_classification" CHECK ("site_agent_draft_held_changes"."classification" IS NULL OR (jsonb_typeof("site_agent_draft_held_changes"."classification") = 'object' AND octet_length("site_agent_draft_held_changes"."classification"::text) <= 16384))
);
--> statement-breakpoint
CREATE TABLE "site_agent_draft_revisions" (
	"agent_id" uuid NOT NULL,
	"rev" integer NOT NULL,
	"author_kind" text NOT NULL,
	"author_user_id" uuid NOT NULL,
	"run_id" uuid,
	"summary" text NOT NULL,
	"fields" text[] NOT NULL,
	"frontmatter" jsonb NOT NULL,
	"memory" text,
	"prompt_sha256" text NOT NULL,
	"scenarios" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"restored_from" integer,
	"squashed" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_agent_draft_revisions_agent_id_rev_pk" PRIMARY KEY("agent_id","rev"),
	CONSTRAINT "site_agent_draft_revisions_rev_positive" CHECK ("site_agent_draft_revisions"."rev" > 0),
	CONSTRAINT "site_agent_draft_revisions_author" CHECK ("site_agent_draft_revisions"."author_kind" IN ('member', 'agent') AND ("site_agent_draft_revisions"."author_kind" = 'agent') = ("site_agent_draft_revisions"."run_id" IS NOT NULL)),
	CONSTRAINT "site_agent_draft_revisions_summary" CHECK (char_length("site_agent_draft_revisions"."summary") BETWEEN 1 AND 200),
	CONSTRAINT "site_agent_draft_revisions_fields" CHECK ("site_agent_draft_revisions"."fields" <@ ARRAY['name', 'role', 'description', 'icon', 'model', 'skills', 'connectors', 'tools.allow', 'tools.deny', 'approval_mode', 'starters', 'prompt', 'memory']::text[]),
	CONSTRAINT "site_agent_draft_revisions_frontmatter" CHECK (jsonb_typeof("site_agent_draft_revisions"."frontmatter") = 'object' AND octet_length("site_agent_draft_revisions"."frontmatter"::text) <= 32768),
	CONSTRAINT "site_agent_draft_revisions_memory" CHECK ("site_agent_draft_revisions"."memory" IS NULL OR "site_agent_draft_revisions"."memory" IN ('all', 'notes_only', 'off')),
	CONSTRAINT "site_agent_draft_revisions_prompt_sha256" CHECK ("site_agent_draft_revisions"."prompt_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "site_agent_draft_revisions_scenarios" CHECK (jsonb_typeof("site_agent_draft_revisions"."scenarios") = 'object' AND octet_length("site_agent_draft_revisions"."scenarios"::text) <= 8192),
	CONSTRAINT "site_agent_draft_revisions_squashed" CHECK ("site_agent_draft_revisions"."squashed" >= 0),
	CONSTRAINT "site_agent_draft_revisions_restored_from" CHECK ("site_agent_draft_revisions"."restored_from" IS NULL OR ("site_agent_draft_revisions"."restored_from" > 0 AND "site_agent_draft_revisions"."restored_from" < "site_agent_draft_revisions"."rev"))
);
--> statement-breakpoint
CREATE TABLE "team_agent_draft_blobs" (
	"team_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"text_content" text NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_agent_draft_blobs_team_id_agent_id_sha256_pk" PRIMARY KEY("team_id","agent_id","sha256"),
	CONSTRAINT "team_agent_draft_blobs_sha256" CHECK ("team_agent_draft_blobs"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "team_agent_draft_blobs_size" CHECK ("team_agent_draft_blobs"."size" = octet_length("team_agent_draft_blobs"."text_content") AND "team_agent_draft_blobs"."size" <= 102400)
);
--> statement-breakpoint
CREATE TABLE "team_agent_draft_held_changes" (
	"team_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"field" text NOT NULL,
	"kind" text NOT NULL,
	"value" jsonb,
	"value_sha256" text,
	"author_user_id" uuid NOT NULL,
	"run_id" uuid,
	"classification" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_agent_draft_held_changes_team_id_agent_id_field_kind_pk" PRIMARY KEY("team_id","agent_id","field","kind"),
	CONSTRAINT "team_agent_draft_held_changes_kind" CHECK ("team_agent_draft_held_changes"."kind" IN ('queued', 'widening')),
	CONSTRAINT "team_agent_draft_held_changes_field" CHECK ("team_agent_draft_held_changes"."field" IN ('name', 'role', 'description', 'icon', 'model', 'skills', 'connectors', 'tools.allow', 'tools.deny', 'approval_mode', 'starters', 'prompt', 'memory')),
	CONSTRAINT "team_agent_draft_held_changes_widening" CHECK (("team_agent_draft_held_changes"."kind" = 'widening') = ("team_agent_draft_held_changes"."run_id" IS NOT NULL) AND ("team_agent_draft_held_changes"."kind" = 'widening') = ("team_agent_draft_held_changes"."classification" IS NOT NULL) AND (NOT ("team_agent_draft_held_changes"."kind" = 'widening') OR "team_agent_draft_held_changes"."field" IN ('tools.allow', 'tools.deny', 'connectors', 'approval_mode', 'memory'))),
	CONSTRAINT "team_agent_draft_held_changes_value" CHECK (CASE WHEN "team_agent_draft_held_changes"."field" = 'prompt' THEN "team_agent_draft_held_changes"."value" IS NULL AND "team_agent_draft_held_changes"."value_sha256" ~ '^[0-9a-f]{64}$' ELSE "team_agent_draft_held_changes"."value_sha256" IS NULL AND ("team_agent_draft_held_changes"."value" IS NULL OR octet_length("team_agent_draft_held_changes"."value"::text) <= 32768) END),
	CONSTRAINT "team_agent_draft_held_changes_classification" CHECK ("team_agent_draft_held_changes"."classification" IS NULL OR (jsonb_typeof("team_agent_draft_held_changes"."classification") = 'object' AND octet_length("team_agent_draft_held_changes"."classification"::text) <= 16384))
);
--> statement-breakpoint
CREATE TABLE "team_agent_draft_revisions" (
	"team_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"rev" integer NOT NULL,
	"author_kind" text NOT NULL,
	"author_user_id" uuid NOT NULL,
	"run_id" uuid,
	"summary" text NOT NULL,
	"fields" text[] NOT NULL,
	"frontmatter" jsonb NOT NULL,
	"memory" text,
	"prompt_sha256" text NOT NULL,
	"scenarios" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"restored_from" integer,
	"squashed" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_agent_draft_revisions_team_id_agent_id_rev_pk" PRIMARY KEY("team_id","agent_id","rev"),
	CONSTRAINT "team_agent_draft_revisions_rev_positive" CHECK ("team_agent_draft_revisions"."rev" > 0),
	CONSTRAINT "team_agent_draft_revisions_author" CHECK ("team_agent_draft_revisions"."author_kind" IN ('member', 'agent') AND ("team_agent_draft_revisions"."author_kind" = 'agent') = ("team_agent_draft_revisions"."run_id" IS NOT NULL)),
	CONSTRAINT "team_agent_draft_revisions_summary" CHECK (char_length("team_agent_draft_revisions"."summary") BETWEEN 1 AND 200),
	CONSTRAINT "team_agent_draft_revisions_fields" CHECK ("team_agent_draft_revisions"."fields" <@ ARRAY['name', 'role', 'description', 'icon', 'model', 'skills', 'connectors', 'tools.allow', 'tools.deny', 'approval_mode', 'starters', 'prompt', 'memory']::text[]),
	CONSTRAINT "team_agent_draft_revisions_frontmatter" CHECK (jsonb_typeof("team_agent_draft_revisions"."frontmatter") = 'object' AND octet_length("team_agent_draft_revisions"."frontmatter"::text) <= 32768),
	CONSTRAINT "team_agent_draft_revisions_memory" CHECK ("team_agent_draft_revisions"."memory" IS NULL OR "team_agent_draft_revisions"."memory" IN ('all', 'notes_only', 'off')),
	CONSTRAINT "team_agent_draft_revisions_prompt_sha256" CHECK ("team_agent_draft_revisions"."prompt_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "team_agent_draft_revisions_scenarios" CHECK (jsonb_typeof("team_agent_draft_revisions"."scenarios") = 'object' AND octet_length("team_agent_draft_revisions"."scenarios"::text) <= 8192),
	CONSTRAINT "team_agent_draft_revisions_squashed" CHECK ("team_agent_draft_revisions"."squashed" >= 0),
	CONSTRAINT "team_agent_draft_revisions_restored_from" CHECK ("team_agent_draft_revisions"."restored_from" IS NULL OR ("team_agent_draft_revisions"."restored_from" > 0 AND "team_agent_draft_revisions"."restored_from" < "team_agent_draft_revisions"."rev"))
);
--> statement-breakpoint
ALTER TABLE "site_agents" ADD COLUMN "builder_team_id" uuid;--> statement-breakpoint
ALTER TABLE "site_agents" ADD COLUMN "draft_memory" text;--> statement-breakpoint
ALTER TABLE "site_agents" ADD COLUMN "builder_run_id" uuid;--> statement-breakpoint
ALTER TABLE "team_agents" ADD COLUMN "draft_memory" text;--> statement-breakpoint
ALTER TABLE "team_agents" ADD COLUMN "builder_run_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_draft_thread_told" ADD CONSTRAINT "agent_draft_thread_told_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_draft_thread_told" ADD CONSTRAINT "agent_draft_thread_told_thread_fk" FOREIGN KEY ("team_id","thread_id") REFERENCES "public"."threads"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_agent_draft_blobs" ADD CONSTRAINT "site_agent_draft_blobs_agent_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."site_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_agent_draft_held_changes" ADD CONSTRAINT "site_agent_draft_held_changes_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_agent_draft_held_changes" ADD CONSTRAINT "site_agent_draft_held_changes_agent_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."site_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_agent_draft_held_changes" ADD CONSTRAINT "site_agent_draft_held_changes_blob_fk" FOREIGN KEY ("agent_id","value_sha256") REFERENCES "public"."site_agent_draft_blobs"("agent_id","sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_agent_draft_revisions" ADD CONSTRAINT "site_agent_draft_revisions_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_agent_draft_revisions" ADD CONSTRAINT "site_agent_draft_revisions_agent_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."site_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_agent_draft_revisions" ADD CONSTRAINT "site_agent_draft_revisions_prompt_fk" FOREIGN KEY ("agent_id","prompt_sha256") REFERENCES "public"."site_agent_draft_blobs"("agent_id","sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_draft_blobs" ADD CONSTRAINT "team_agent_draft_blobs_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_draft_blobs" ADD CONSTRAINT "team_agent_draft_blobs_agent_fk" FOREIGN KEY ("team_id","agent_id") REFERENCES "public"."team_agents"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_draft_held_changes" ADD CONSTRAINT "team_agent_draft_held_changes_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_draft_held_changes" ADD CONSTRAINT "team_agent_draft_held_changes_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_draft_held_changes" ADD CONSTRAINT "team_agent_draft_held_changes_agent_fk" FOREIGN KEY ("team_id","agent_id") REFERENCES "public"."team_agents"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_draft_held_changes" ADD CONSTRAINT "team_agent_draft_held_changes_blob_fk" FOREIGN KEY ("team_id","agent_id","value_sha256") REFERENCES "public"."team_agent_draft_blobs"("team_id","agent_id","sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_draft_revisions" ADD CONSTRAINT "team_agent_draft_revisions_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_draft_revisions" ADD CONSTRAINT "team_agent_draft_revisions_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_draft_revisions" ADD CONSTRAINT "team_agent_draft_revisions_agent_fk" FOREIGN KEY ("team_id","agent_id") REFERENCES "public"."team_agents"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_draft_revisions" ADD CONSTRAINT "team_agent_draft_revisions_prompt_fk" FOREIGN KEY ("team_id","agent_id","prompt_sha256") REFERENCES "public"."team_agent_draft_blobs"("team_id","agent_id","sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_draft_thread_told_thread_idx" ON "agent_draft_thread_told" USING btree ("team_id","thread_id");--> statement-breakpoint
CREATE INDEX "team_agent_draft_held_changes_author_idx" ON "team_agent_draft_held_changes" USING btree ("team_id","author_user_id");--> statement-breakpoint
CREATE INDEX "team_agent_draft_revisions_author_idx" ON "team_agent_draft_revisions" USING btree ("team_id","author_user_id");--> statement-breakpoint
CREATE INDEX "site_agents_builder_run_idx" ON "site_agents" USING btree ("builder_run_id") WHERE "site_agents"."builder_run_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "team_agents_builder_run_idx" ON "team_agents" USING btree ("team_id","builder_run_id") WHERE "team_agents"."builder_run_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "site_agents" ADD CONSTRAINT "site_agents_draft_memory" CHECK ("site_agents"."draft_memory" IS NULL OR "site_agents"."draft_memory" IN ('all', 'notes_only', 'off'));--> statement-breakpoint
ALTER TABLE "site_agents" ADD CONSTRAINT "site_agents_builder_turn" CHECK (("site_agents"."builder_run_id" IS NULL) = ("site_agents"."builder_team_id" IS NULL));--> statement-breakpoint
ALTER TABLE "team_agents" ADD CONSTRAINT "team_agents_draft_memory" CHECK ("team_agents"."draft_memory" IS NULL OR "team_agents"."draft_memory" IN ('all', 'notes_only', 'off'));
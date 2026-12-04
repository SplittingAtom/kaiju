CREATE TABLE "workspace_file_versions" (
	"team_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"path" text NOT NULL,
	"version" integer NOT NULL,
	"sha256" text NOT NULL,
	"blob_key" text NOT NULL,
	"size" bigint NOT NULL,
	"origin" text NOT NULL,
	"run_id" uuid,
	"tool_call_id" text,
	"summary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_file_versions_team_id_id_pk" PRIMARY KEY("team_id","id"),
	CONSTRAINT "workspace_file_versions_path" CHECK (octet_length("workspace_file_versions"."path") BETWEEN 1 AND 1024 AND "workspace_file_versions"."path" !~ '(^/|^\.\./|/\.\./|/\.\.$|^\.\.$|//)'),
	CONSTRAINT "workspace_file_versions_content" CHECK ("workspace_file_versions"."sha256" ~ '^[0-9a-f]{64}$' AND char_length("workspace_file_versions"."blob_key") BETWEEN 1 AND 1024),
	CONSTRAINT "workspace_file_versions_numbers" CHECK ("workspace_file_versions"."version" > 0 AND "workspace_file_versions"."size" >= 0),
	CONSTRAINT "workspace_file_versions_origin" CHECK ("workspace_file_versions"."origin" IN ('before_review', 'member_save', 'proposal_commit', 'restore')),
	CONSTRAINT "workspace_file_versions_proposal" CHECK ("workspace_file_versions"."origin" = 'proposal_commit' OR ("workspace_file_versions"."run_id" IS NULL AND "workspace_file_versions"."tool_call_id" IS NULL AND "workspace_file_versions"."summary" IS NULL)),
	CONSTRAINT "workspace_file_versions_tool_call" CHECK ("workspace_file_versions"."tool_call_id" IS NULL OR ("workspace_file_versions"."run_id" IS NOT NULL AND char_length("workspace_file_versions"."tool_call_id") BETWEEN 1 AND 200)),
	CONSTRAINT "workspace_file_versions_summary" CHECK ("workspace_file_versions"."summary" IS NULL OR char_length("workspace_file_versions"."summary") BETWEEN 1 AND 500)
);
--> statement-breakpoint
ALTER TABLE "workspace_file_versions" ADD CONSTRAINT "workspace_file_versions_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_file_versions" ADD CONSTRAINT "workspace_file_versions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_file_versions_path_uniq" ON "workspace_file_versions" USING btree ("team_id","user_id","path","version");--> statement-breakpoint
CREATE INDEX "workspace_file_versions_sha_idx" ON "workspace_file_versions" USING btree ("team_id","user_id","sha256");--> statement-breakpoint
CREATE INDEX "workspace_file_versions_run_idx" ON "workspace_file_versions" USING btree ("team_id","run_id") WHERE "workspace_file_versions"."run_id" IS NOT NULL;
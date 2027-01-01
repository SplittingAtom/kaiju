CREATE TABLE "team_skill_backup_versions" (
	"team_id" uuid NOT NULL,
	"skill_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text NOT NULL,
	"commit" text,
	"tag" text,
	"pushed_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_attempt_at" timestamp with time zone,
	CONSTRAINT "team_skill_backup_versions_team_id_skill_id_version_pk" PRIMARY KEY("team_id","skill_id","version"),
	CONSTRAINT "team_skill_backup_versions_status" CHECK (("team_skill_backup_versions"."status" = 'pushed' AND "team_skill_backup_versions"."commit" ~ '^[0-9a-f]{40}$' AND "team_skill_backup_versions"."tag" IS NOT NULL AND "team_skill_backup_versions"."pushed_at" IS NOT NULL AND "team_skill_backup_versions"."last_error" IS NULL)
        OR ("team_skill_backup_versions"."status" = 'failed' AND "team_skill_backup_versions"."commit" IS NULL AND "team_skill_backup_versions"."last_error" IS NOT NULL AND "team_skill_backup_versions"."attempts" > 0)),
	CONSTRAINT "team_skill_backup_versions_last_error" CHECK ("team_skill_backup_versions"."last_error" IS NULL OR char_length("team_skill_backup_versions"."last_error") <= 500)
);
--> statement-breakpoint
CREATE TABLE "team_skill_backups" (
	"team_id" uuid PRIMARY KEY NOT NULL,
	"connection_id" uuid NOT NULL,
	"host_repo_id" text NOT NULL,
	"repository" text NOT NULL,
	"branch" text NOT NULL,
	"last_error" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_skill_backups_host_repo_id" CHECK (char_length("team_skill_backups"."host_repo_id") BETWEEN 1 AND 64 AND "team_skill_backups"."host_repo_id" ~ '^[A-Za-z0-9_=-]+$'),
	CONSTRAINT "team_skill_backups_repository" CHECK (char_length("team_skill_backups"."repository") BETWEEN 3 AND 201),
	CONSTRAINT "team_skill_backups_branch" CHECK (char_length("team_skill_backups"."branch") BETWEEN 1 AND 255),
	CONSTRAINT "team_skill_backups_failures" CHECK ("team_skill_backups"."failures" >= 0),
	CONSTRAINT "team_skill_backups_last_error" CHECK ("team_skill_backups"."last_error" IS NULL OR char_length("team_skill_backups"."last_error") <= 500)
);
--> statement-breakpoint
ALTER TABLE "team_skill_backup_versions" ADD CONSTRAINT "team_skill_backup_versions_team_id_team_skill_backups_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."team_skill_backups"("team_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_skill_backup_versions" ADD CONSTRAINT "team_skill_backup_versions_version_fk" FOREIGN KEY ("team_id","skill_id","version") REFERENCES "public"."team_skill_versions"("team_id","skill_id","version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_skill_backups" ADD CONSTRAINT "team_skill_backups_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_skill_backups" ADD CONSTRAINT "team_skill_backups_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_skill_backups" ADD CONSTRAINT "team_skill_backups_connection_fk" FOREIGN KEY ("team_id","connection_id") REFERENCES "public"."git_connections"("team_id","id") ON DELETE cascade ON UPDATE no action;
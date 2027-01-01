CREATE TABLE "skill_repo_pushes" (
	"repo_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"status" text NOT NULL,
	"placed" boolean DEFAULT false NOT NULL,
	"commit" text,
	"tag" text,
	"pushed_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_attempt_at" timestamp with time zone,
	CONSTRAINT "skill_repo_pushes_repo_id_version_id_pk" PRIMARY KEY("repo_id","version_id"),
	CONSTRAINT "skill_repo_pushes_status" CHECK (("skill_repo_pushes"."status" = 'pushed' AND "skill_repo_pushes"."commit" IS NOT NULL AND "skill_repo_pushes"."tag" IS NOT NULL AND "skill_repo_pushes"."pushed_at" IS NOT NULL AND "skill_repo_pushes"."last_error" IS NULL)
        OR ("skill_repo_pushes"."status" = 'failed' AND NOT "skill_repo_pushes"."placed" AND "skill_repo_pushes"."commit" IS NULL AND "skill_repo_pushes"."last_error" IS NOT NULL AND char_length("skill_repo_pushes"."last_error") <= 500))
);
--> statement-breakpoint
ALTER TABLE "skill_repos" DROP CONSTRAINT "skill_repos_error";--> statement-breakpoint
ALTER TABLE "skill_repos" ADD COLUMN "public" boolean;--> statement-breakpoint
ALTER TABLE "skill_repos" ADD COLUMN "public_ok_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "skill_repo_pushes" ADD CONSTRAINT "skill_repo_pushes_repo_id_skill_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."skill_repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_repo_pushes" ADD CONSTRAINT "skill_repo_pushes_version_id_registry_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."registry_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "skill_repo_pushes_version_idx" ON "skill_repo_pushes" USING btree ("version_id");--> statement-breakpoint
ALTER TABLE "skill_repos" ADD CONSTRAINT "skill_repos_error" CHECK (("skill_repos"."error_code" IS NULL) = ("skill_repos"."error_message" IS NULL)
        AND ("skill_repos"."error_code" IS NULL) = ("skill_repos"."failures" = 0)
        AND ("skill_repos"."error_code" IS NULL OR "skill_repos"."error_code" IN ('host_not_allowed', 'token_unreadable', 'sign_in_refused', 'branch_not_found', 'folder_not_found', 'no_skills', 'too_large', 'timed_out', 'fetch_failed', 'push_failed'))
        AND ("skill_repos"."error_message" IS NULL OR char_length("skill_repos"."error_message") <= 500)
        AND "skill_repos"."failures" >= 0);
CREATE TABLE "skill_repo_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repo_id" uuid NOT NULL,
	"name" text NOT NULL,
	"state" text NOT NULL,
	"problem" text,
	"problem_message" text,
	"skill_id" uuid,
	"commit" text NOT NULL,
	"semver" text,
	"package_hash" text,
	"package_storage_key" text,
	"package_size_bytes" integer,
	"manifest" jsonb,
	"verdict" "scan_verdict",
	"scan" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_repo_entries_name" UNIQUE("repo_id","name"),
	CONSTRAINT "skill_repo_entries_skill" UNIQUE("skill_id"),
	CONSTRAINT "skill_repo_entries_name_size" CHECK (char_length("skill_repo_entries"."name") BETWEEN 1 AND 100),
	CONSTRAINT "skill_repo_entries_state" CHECK ("skill_repo_entries"."state" IN ('new', 'newer', 'unchanged', 'conflicting', 'invalid', 'held_back', 'gone')),
	CONSTRAINT "skill_repo_entries_problem" CHECK (("skill_repo_entries"."problem" IS NOT NULL) = ("skill_repo_entries"."state" IN ('conflicting', 'invalid', 'held_back'))
        AND ("skill_repo_entries"."problem" IS NULL) = ("skill_repo_entries"."problem_message" IS NULL)
        AND ("skill_repo_entries"."problem" IS NULL OR "skill_repo_entries"."problem" IN ('name_taken', 'package_rules', 'scan_block', 'version_reused', 'version_not_newer', 'needs_skill_level'))
        AND ("skill_repo_entries"."problem_message" IS NULL OR char_length("skill_repo_entries"."problem_message") <= 500)),
	CONSTRAINT "skill_repo_entries_commit" CHECK ("skill_repo_entries"."commit" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
	CONSTRAINT "skill_repo_entries_package" CHECK (("skill_repo_entries"."package_hash" IS NULL OR "skill_repo_entries"."package_hash" ~ '^[0-9a-f]{64}$')
        AND ("skill_repo_entries"."package_storage_key" IS NULL) = ("skill_repo_entries"."package_size_bytes" IS NULL)
        AND ("skill_repo_entries"."package_storage_key" IS NULL OR ("skill_repo_entries"."package_hash" IS NOT NULL
          AND "skill_repo_entries"."semver" IS NOT NULL AND "skill_repo_entries"."manifest" IS NOT NULL AND "skill_repo_entries"."scan" IS NOT NULL))
        AND ("skill_repo_entries"."verdict" IS NULL) = ("skill_repo_entries"."scan" IS NULL)),
	CONSTRAINT "skill_repo_entries_offered" CHECK ("skill_repo_entries"."state" NOT IN ('new', 'newer') OR "skill_repo_entries"."package_storage_key" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "skill_repos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"tag_id" uuid,
	"url" text NOT NULL,
	"branch" text DEFAULT 'main' NOT NULL,
	"folder" text DEFAULT 'skills' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"token_sealed" text,
	"token_username" text,
	"token_hint" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"next_check_at" timestamp with time zone,
	"check_requested_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"commit" text,
	"error_code" text,
	"error_message" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_repos_tag" UNIQUE("tag_id"),
	CONSTRAINT "skill_repos_kind" CHECK ("skill_repos"."kind" IN ('site', 'topic')),
	CONSTRAINT "skill_repos_tag_kind" CHECK (("skill_repos"."kind" = 'topic') = ("skill_repos"."tag_id" IS NOT NULL)),
	CONSTRAINT "skill_repos_url" CHECK ("skill_repos"."url" ~ '^https://[^/?#@[:space:]]+/[^?#[:space:]]*$' AND char_length("skill_repos"."url") <= 2048),
	CONSTRAINT "skill_repos_branch" CHECK (char_length("skill_repos"."branch") BETWEEN 1 AND 100),
	CONSTRAINT "skill_repos_folder" CHECK (char_length("skill_repos"."folder") <= 200),
	CONSTRAINT "skill_repos_token" CHECK (("skill_repos"."token_sealed" IS NULL) = ("skill_repos"."token_hint" IS NULL)
        AND ("skill_repos"."token_sealed" IS NULL) = ("skill_repos"."token_username" IS NULL)
        AND ("skill_repos"."token_sealed" IS NULL OR ("skill_repos"."token_sealed" ~ '^e1\.[A-Za-z0-9_.-]+$'
          AND char_length("skill_repos"."token_sealed") <= 16384))
        AND ("skill_repos"."token_hint" IS NULL OR char_length("skill_repos"."token_hint") <= 16)),
	CONSTRAINT "skill_repos_commit" CHECK ("skill_repos"."commit" IS NULL OR "skill_repos"."commit" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
	CONSTRAINT "skill_repos_error" CHECK (("skill_repos"."error_code" IS NULL) = ("skill_repos"."error_message" IS NULL)
        AND ("skill_repos"."error_code" IS NULL) = ("skill_repos"."failures" = 0)
        AND ("skill_repos"."error_code" IS NULL OR "skill_repos"."error_code" IN ('host_not_allowed', 'token_unreadable', 'sign_in_refused', 'branch_not_found', 'folder_not_found', 'no_skills', 'too_large', 'timed_out', 'fetch_failed'))
        AND ("skill_repos"."error_message" IS NULL OR char_length("skill_repos"."error_message") <= 500)
        AND "skill_repos"."failures" >= 0)
);
--> statement-breakpoint
ALTER TABLE "skill_repo_entries" ADD CONSTRAINT "skill_repo_entries_repo_id_skill_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."skill_repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_repo_entries" ADD CONSTRAINT "skill_repo_entries_skill_id_registry_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."registry_skills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_repos" ADD CONSTRAINT "skill_repos_tag_id_registry_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."registry_tags"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_repos" ADD CONSTRAINT "skill_repos_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "skill_repo_entries_state_idx" ON "skill_repo_entries" USING btree ("repo_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_repos_one_site" ON "skill_repos" USING btree ("kind") WHERE "skill_repos"."kind" = 'site';--> statement-breakpoint
-- The Site Skills Repo (KOBE-1188): every install has this one row and keeps it; a Site admin may
-- point it elsewhere or turn it off. Nothing is fetched until its host is in the egress ceiling.
INSERT INTO "skill_repos" ("kind", "url") VALUES ('site', 'https://github.com/SplittingAtom/KaijuSiteSkills.git') ON CONFLICT DO NOTHING;

CREATE TABLE "skill_repo_rejections" (
	"repo_id" uuid NOT NULL,
	"name" text NOT NULL,
	"semver" text NOT NULL,
	"rejected_by" uuid NOT NULL,
	"rejected_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_repo_rejections_repo_id_name_pk" PRIMARY KEY("repo_id","name"),
	CONSTRAINT "skill_repo_rejections_name_size" CHECK (char_length("skill_repo_rejections"."name") BETWEEN 1 AND 100),
	CONSTRAINT "skill_repo_rejections_semver" CHECK (char_length("skill_repo_rejections"."semver") BETWEEN 5 AND 32)
);
--> statement-breakpoint
ALTER TABLE "skill_repo_entries" DROP CONSTRAINT "skill_repo_entries_state";--> statement-breakpoint
ALTER TABLE "skill_repo_entries" DROP CONSTRAINT "skill_repo_entries_offered";--> statement-breakpoint
ALTER TABLE "skill_repo_rejections" ADD CONSTRAINT "skill_repo_rejections_repo_id_skill_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."skill_repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_repo_rejections" ADD CONSTRAINT "skill_repo_rejections_rejected_by_users_id_fk" FOREIGN KEY ("rejected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_repo_entries" ADD CONSTRAINT "skill_repo_entries_state" CHECK ("skill_repo_entries"."state" IN ('new', 'newer', 'unchanged', 'conflicting', 'invalid', 'held_back', 'gone', 'rejected'));--> statement-breakpoint
ALTER TABLE "skill_repo_entries" ADD CONSTRAINT "skill_repo_entries_offered" CHECK ("skill_repo_entries"."state" NOT IN ('new', 'newer', 'rejected') OR "skill_repo_entries"."package_storage_key" IS NOT NULL);
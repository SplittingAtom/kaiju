ALTER TABLE "skill_repos" ADD COLUMN "direction" text;--> statement-breakpoint
ALTER TABLE "skill_repos" ADD COLUMN "active_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "skill_repos" ADD CONSTRAINT "skill_repos_direction" CHECK (("skill_repos"."kind" = 'topic') = ("skill_repos"."direction" IS NOT NULL)
        AND ("skill_repos"."direction" IS NULL OR "skill_repos"."direction" IN ('get', 'back_up'))
        AND ("skill_repos"."active_at" IS NULL OR ("skill_repos"."direction" IS NOT NULL AND "skill_repos"."direction" = 'get')));
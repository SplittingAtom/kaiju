-- KOBE-992: Delete (retire) a Workspace skill. deleted_at marks a skill a Workspace admin deleted
-- (always archived too); its name is freed at once (DS-1), so the per-team name uniqueness covers
-- live skills only. Restore within 30 days is the server's (DS-2); versions are never touched.
ALTER TABLE "team_skills" DROP CONSTRAINT "team_skills_slug_unique";--> statement-breakpoint
ALTER TABLE "team_skills" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "team_skills_slug_live_unique" ON "team_skills" USING btree ("team_id","slug") WHERE "team_skills"."deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "team_skills" ADD CONSTRAINT "team_skills_deleted_archived" CHECK ("team_skills"."deleted_at" IS NULL OR "team_skills"."archived_at" IS NOT NULL);
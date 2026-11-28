-- kobe:no-transaction
-- KOBE-852 (AO-3): the console homes' summary tiles count a team's runs and approvals of the last
-- 24 hours and 7 days (services/server src/admin-summary/queries.ts). Without these, each count
-- walks every run (or approval) the team ever had through runs_thread_idx / approvals_user_idx.
-- SQL-only (not in the drizzle schema, like runs_skill_uses_idx). Built CONCURRENTLY outside a
-- transaction (KOBE-734): reads and writes continue while they build; an interrupted build is
-- dropped and rebuilt on the rerun. Index conditions team_id (uuid equality) and created_at
-- (timestamptz comparison) are LEAKPROOF, so they stay index conditions under FORCE RLS.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "runs_team_created_idx" ON "runs" USING btree ("team_id", "created_at");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "approvals_team_created_idx" ON "approvals" USING btree ("team_id", "created_at");

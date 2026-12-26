-- kobe:no-transaction
-- KOBE-1089 (perf P10): the run sweep (every server replica and the scheduler, every Workspace)
-- first asks whether the team has a live run (services/server src/runs/sweeper.ts runWorkOf).
-- Without this, an idle Workspace's check walks every run the team ever had. A partial index of
-- the few queued, running and approval-waiting runs answers it at once. SQL-only (not in the
-- drizzle schema, like runs_team_created_idx). Built CONCURRENTLY outside a transaction
-- (KOBE-734): reads and writes continue while it builds; an interrupted build is dropped and
-- rebuilt on the rerun. Its index condition team_id (uuid equality) is LEAKPROOF, so it stays an
-- index condition under FORCE RLS.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "runs_live_idx" ON "runs" USING btree ("team_id") WHERE "status" IN ('queued', 'running', 'waiting_approval');

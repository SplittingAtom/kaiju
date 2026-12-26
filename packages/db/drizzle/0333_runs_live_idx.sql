-- kobe:no-transaction
-- KOBE-1089 (perf P10): the run sweep (every server replica and the scheduler, every Workspace)
-- first asks whether the team has a live run (services/server src/runs/sweeper.ts runWorkOf).
-- Without this, an idle Workspace's check walks every run the team ever had. A partial index of
-- the few queued, running and approval-waiting runs answers it at once. SQL-only (not in the
-- drizzle schema, like runs_team_created_idx). Built CONCURRENTLY outside a transaction
-- (KOBE-734): reads and writes continue while it builds; an interrupted build is dropped and
-- rebuilt on the rerun. Its index condition team_id (uuid equality) is LEAKPROOF, so it stays an
-- index condition under FORCE RLS.
-- It also serves the scheduler's owner sweep and cancelScheduledRuns (KOBE-252: team_id, then
-- trigger = 'schedule' filtered on the few live rows), which the planner already preferred to
-- runs_schedule_live_idx (fewer buffers, EXPLAIN in docs/ledger/KOBE-1089.md). That index's rows
-- are a subset of this one's, so it is dropped after this one exists: one index fewer to write on
-- every run's status change. Safe for the release still serving during the upgrade (its queries
-- read this index).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "runs_live_idx" ON "runs" USING btree ("team_id") WHERE "status" IN ('queued', 'running', 'waiting_approval');--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "runs_schedule_live_idx";

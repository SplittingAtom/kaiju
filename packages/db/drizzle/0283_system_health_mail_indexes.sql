-- kobe:no-transaction
-- KOBE-949 (review of KOBE-930): the System health Mail check reads the two email outboxes' settled
-- attempts (a send, a final failure, or a pending retry after a failure) newest first, and counts
-- the failures of the last hour (services/server src/system-health/checks/services/mail.ts). The
-- only other index on either table is the partial pending-row index of the delivery workers, so
-- each read walked a Workspace's whole outbox. These partial indexes hold only settled attempts,
-- keyed by the time of the attempt, so both reads are a short range on one index. The predicate is
-- the check's own WHERE clause, word for word (`SETTLED` in mail.ts), so the planner proves it.
-- SQL-only (not in the drizzle schema, like runs_team_created_idx). Built CONCURRENTLY outside a
-- transaction (KOBE-734): sends continue while they build. Index conditions team_id (uuid
-- equality) and the timestamptz comparison are LEAKPROOF, so they stay index conditions under
-- FORCE RLS.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "notification_emails_settled_idx" ON "notification_emails" USING btree ("team_id", (coalesce("sent_at", "next_attempt_at"))) WHERE "attempts" > 0 AND ("status" IN ('sent', 'failed') OR ("status" = 'pending' AND "last_error" IS NOT NULL));--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "budget_alert_emails_settled_idx" ON "budget_alert_emails" USING btree ((coalesce("sent_at", "next_attempt_at"))) WHERE "attempts" > 0 AND ("status" IN ('sent', 'failed') OR ("status" = 'pending' AND "last_error" IS NOT NULL));

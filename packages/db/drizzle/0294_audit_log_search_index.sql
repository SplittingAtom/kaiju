-- kobe:no-transaction
-- KOBE-972: the audit log viewers' free-text search (`q` on /v1/site/audit and /v1/team/audit and
-- their exports) matches the action name and the target's values (packages/db src/audit/read.ts).
-- Its index condition is `(action || ' ' || target::text) ILIKE '%…%'`, a superset of what the
-- search shows (the Site wall then drops hidden keys row by row), served by this trigram index so a
-- search does not walk the whole log. audit_log has no row level security (the team view filters
-- on team_id itself), so the non-LEAKPROOF ILIKE may be an index condition. pg_trgm comes from
-- 0013. SQL-only (not in the drizzle schema, like runs_team_created_idx). Built CONCURRENTLY
-- outside a transaction (KOBE-734): the append-only log keeps taking writes while it builds.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "audit_log_search_trgm_idx" ON "audit_log" USING gin ((("action" || ' ') || ("target")::text) gin_trgm_ops);

-- KOBE-986 (connector input requests): row security for 0307_mcp_elicitations. Custom, so
-- db:rebase keeps this SQL as written. ENABLE + FORCE RLS and the canonical team policy on
-- kobe.team_id (set by withTeam()). No break_glass_read policy: a request's answer is never kept
-- and the card is shown from the run's events. The table is new and empty: nothing is backfilled.
ALTER TABLE "mcp_elicitations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mcp_elicitations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "mcp_elicitations"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);

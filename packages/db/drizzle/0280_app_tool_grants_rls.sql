-- KOBE-642 (app write grants): row security for 0279_app_tool_grants. Custom, so db:rebase keeps
-- this SQL as written. ENABLE + FORCE RLS and the canonical team policy on kobe.team_id (set by
-- withTeam()). No break_glass_read policy: a grant is a team setting, not conversation content.
-- The table is new and empty: nothing is backfilled.
ALTER TABLE "app_tool_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app_tool_grants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "app_tool_grants"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);

-- KOBE-1129 (Workspace Rail, WR-3): team isolation for workspace_rail_layouts of 0330. Custom, so
-- db:rebase keeps this SQL as written. ENABLE + FORCE RLS and the canonical policy on kobe.team_id
-- (set by withTeam()). No break_glass_read policy: the rows hold a member's open section ids and
-- their heights, never conversation or file content. The server reads and writes only the acting
-- member's own row. The table is new and empty: nothing is backfilled.
ALTER TABLE "workspace_rail_layouts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace_rail_layouts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "workspace_rail_layouts"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);

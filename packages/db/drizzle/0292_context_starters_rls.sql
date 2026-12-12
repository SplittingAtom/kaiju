-- KOBE-1001 (context-aware starters, spec docs/specs/smart-starters.md 7.3): team isolation for
-- the two tables of 0291. Custom, so db:rebase keeps this SQL as written. ENABLE + FORCE RLS and
-- the canonical policy on kobe.team_id (set by withTeam()). No break_glass_read policy: the rows
-- hold a member's generated chip text, hashes and a hide flag, never conversation content. The
-- tables are new and empty.
ALTER TABLE "context_starter_cache" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "context_starter_cache" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "context_starter_cache"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "context_starter_member_prefs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "context_starter_member_prefs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "context_starter_member_prefs"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);

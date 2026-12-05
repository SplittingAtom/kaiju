-- KOBE-893 (Smart Starters SS-A, spec docs/specs/smart-starters.md): team isolation for the three
-- tables of 0274. Custom, so db:rebase keeps this SQL as written. ENABLE + FORCE RLS and the
-- canonical policy on kobe.team_id (set by withTeam()). No break_glass_read policy: the tables
-- hold derived chips, counts and opt-outs, not conversation content. The tables are new and empty.
ALTER TABLE "smart_starters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "smart_starters" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "smart_starters"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "smart_starter_resources" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "smart_starter_resources" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "smart_starter_resources"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "smart_starter_opt_outs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "smart_starter_opt_outs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "smart_starter_opt_outs"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);

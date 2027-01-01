-- KOBE-1194 (a Workspace's skill backup): row security for 0347_team_skill_backups. Custom, so
-- db:rebase keeps this SQL as written. ENABLE + FORCE RLS and the canonical team policy on
-- kobe.team_id (set by withTeam()). No break_glass_read policy: which repository a Workspace uses
-- is not for the Site to see. The tables are new and empty: nothing is backfilled.
ALTER TABLE "team_skill_backups" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "team_skill_backups" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "team_skill_backups"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "team_skill_backup_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "team_skill_backup_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "team_skill_backup_versions"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);

-- KOBE-1208 (Shared Folders, attachments): row security for 0353_attached_folders. Custom, so
-- db:rebase keeps this SQL as written. ENABLE + FORCE RLS and the canonical team policy on
-- kobe.team_id (set by withTeam()). No break_glass_read policy (as projects and project_members).
-- The tables are new and empty: nothing is backfilled.
ALTER TABLE "project_attached_folders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "project_attached_folders" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "project_attached_folders"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "thread_attached_folders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "thread_attached_folders" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "thread_attached_folders"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);

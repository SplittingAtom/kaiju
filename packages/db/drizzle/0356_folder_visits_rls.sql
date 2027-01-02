-- KOBE-1207 (Shared Folders UI8): row security for 0355_folder_visits. Custom, so db:rebase keeps this
-- SQL as written. ENABLE + FORCE RLS and the canonical team policy on kobe.team_id (set by
-- withTeam()). No break_glass_read policy: when a member opened a folder is nobody else's to read.
-- The table is new and empty: nothing is backfilled.
ALTER TABLE "folder_visits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "folder_visits" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "folder_visits"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);

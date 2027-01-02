-- KOBE-1226: row security for thread_visits. Custom, so db:rebase keeps this SQL as written.
-- ENABLE + FORCE RLS and the canonical team policy on kobe.team_id (set by withTeam()). No
-- break_glass_read policy: when a member opened a conversation is nobody else's to read.
-- The table is new and empty: nothing is backfilled.
ALTER TABLE "thread_visits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "thread_visits" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "thread_visits"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);

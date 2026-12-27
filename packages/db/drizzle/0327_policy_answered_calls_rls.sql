-- KOBE-1094 (review CR-4): row security for 0326_policy_answered_calls. Custom, so db:rebase
-- keeps this SQL as written. ENABLE + FORCE RLS and the canonical team policy on kobe.team_id
-- (set by withTeam()). No break_glass_read policy: the rows hold tool call ids only. The table is
-- new and empty: nothing is backfilled.
ALTER TABLE "policy_answered_calls" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "policy_answered_calls" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "policy_answered_calls"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);

-- KOBE-963 (skill builder SB-10, KOBE-962 review L5): team isolation for skill_draft_thread_told
-- (0288). Custom, so db:rebase keeps this SQL as written. The canonical policy, as in
-- 0001_team_rls.sql; the table is new and empty, so nothing is backfilled and FORCE RLS needs no
-- lifting (a conversation with no row falls back to its agent's own newest revision of the draft,
-- as before KOBE-962's per-draft mark). No break_glass_read policy: a row holds a revision number
-- of a draft and a conversation, no content. No legal-hold trigger for the same reason.
ALTER TABLE "skill_draft_thread_told" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "skill_draft_thread_told" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "skill_draft_thread_told"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);

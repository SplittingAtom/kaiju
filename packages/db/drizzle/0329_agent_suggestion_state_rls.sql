-- KOBE-1097 (review CR-7): agent_suggestion_state becomes a user table, the documented exception
-- of CLAUDE.md (KOBE-934, user-approved 2026-12-09). Custom, so db:rebase keeps this SQL as
-- written. Each row is one member's own offer throttle and opt-out (two timestamps, no team data,
-- no memory text). ENABLE + FORCE RLS and the canonical user policy on kaiju.user_id, which only
-- withUser() sets, transaction-locally. user_id is already NOT NULL (the primary key); existing
-- rows stay as they are.
--
-- Deliberately NO break_glass_read policy: no admin path reads another member's suggestion state.
ALTER TABLE "agent_suggestion_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_suggestion_state" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "user_isolation" ON "agent_suggestion_state"
  USING ("user_id" = NULLIF(current_setting('kaiju.user_id', true), '')::uuid)
  WITH CHECK ("user_id" = NULLIF(current_setting('kaiju.user_id', true), '')::uuid);

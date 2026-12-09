-- KOBE-934 (Site-level member credentials): row security for 0284_member_connector_credentials.
-- Custom, so db:rebase keeps this SQL as written. A user table, not a team table: the documented
-- exception of CLAUDE.md (KOBE-934, user-approved 2026-12-09). ENABLE + FORCE RLS and the canonical
-- user policy on kaiju.user_id, which only withUser() sets, transaction-locally.
--
-- Deliberately NO break_glass_read policy: a credential is not content a Site admin may read, even
-- under a grant, and no admin path reads another member's row. Legal hold does not apply: a
-- credential is not retained content, and the member must be able to remove it and be deleted
-- while a hold is active (their audit trail is in audit_log). The table is new and empty.
ALTER TABLE "member_connector_credentials" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "member_connector_credentials" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "user_isolation" ON "member_connector_credentials"
  USING ("user_id" = NULLIF(current_setting('kaiju.user_id', true), '')::uuid)
  WITH CHECK ("user_id" = NULLIF(current_setting('kaiju.user_id', true), '')::uuid);

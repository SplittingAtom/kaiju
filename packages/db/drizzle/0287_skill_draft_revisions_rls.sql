-- KOBE-961 (skill builder SB-8..SB-10, SB-D4): row security for the draft revisions, their content
-- and the queued builder edits of 0286_skill_draft_revisions. Custom, so db:rebase keeps this SQL
-- as written. The tables are new and empty, so nothing is backfilled and FORCE RLS needs no lifting.
--
-- Team isolation, as in 0001_team_rls.sql: ENABLE + FORCE RLS and the canonical policy. Who in the
-- team reads or writes them is the server's decision (the draft's rules: its author, and the team's
-- Builders and Team admins once it is shared). Break-glass (D10): they are copies of draft content,
-- so a SELECT-only break_glass_read policy shaped like skill_draft_files' (0144): a team grant reads
-- them all, a user grant those of drafts the user authored or the rows they wrote, a thread grant
-- none.
--
-- Legal hold: no triggers here. These rows are working copies of content that lived in
-- skill_draft_files, whose triggers (0144) keep what an edit overwrites or deletes while a hold
-- covers its author or writer; pruning a revision or its content loses nothing a hold needs.
-- Queued edits not yet applied are lost with their draft when it is deleted (accepted: they never
-- reached skill_draft_files, so no legal hold covers them).

ALTER TABLE "skill_draft_revisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "skill_draft_revisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "skill_draft_revisions"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "break_glass_read" ON "skill_draft_revisions" FOR SELECT
  USING (
    "team_id" = (SELECT g.team_id FROM "public"."break_glass_active_grant"() g)
    AND (SELECT g.thread_id FROM "public"."break_glass_active_grant"() g) IS NULL
    AND ((SELECT g.user_id FROM "public"."break_glass_active_grant"() g) IS NULL
      OR "author_user_id" = (SELECT g.user_id FROM "public"."break_glass_active_grant"() g)
      OR EXISTS (
        SELECT 1 FROM "public"."skill_drafts" d
         WHERE d."team_id" = "skill_draft_revisions"."team_id" AND d."id" = "skill_draft_revisions"."draft_id"
           AND d."owner_user_id" = (SELECT g.user_id FROM "public"."break_glass_active_grant"() g)))
  );--> statement-breakpoint

ALTER TABLE "skill_draft_blobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "skill_draft_blobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "skill_draft_blobs"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "break_glass_read" ON "skill_draft_blobs" FOR SELECT
  USING (
    "team_id" = (SELECT g.team_id FROM "public"."break_glass_active_grant"() g)
    AND (SELECT g.thread_id FROM "public"."break_glass_active_grant"() g) IS NULL
    AND ((SELECT g.user_id FROM "public"."break_glass_active_grant"() g) IS NULL
      OR EXISTS (
        SELECT 1 FROM "public"."skill_drafts" d
         WHERE d."team_id" = "skill_draft_blobs"."team_id" AND d."id" = "skill_draft_blobs"."draft_id"
           AND d."owner_user_id" = (SELECT g.user_id FROM "public"."break_glass_active_grant"() g)))
  );--> statement-breakpoint

ALTER TABLE "skill_draft_queued_edits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "skill_draft_queued_edits" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "skill_draft_queued_edits"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "break_glass_read" ON "skill_draft_queued_edits" FOR SELECT
  USING (
    "team_id" = (SELECT g.team_id FROM "public"."break_glass_active_grant"() g)
    AND (SELECT g.thread_id FROM "public"."break_glass_active_grant"() g) IS NULL
    AND ((SELECT g.user_id FROM "public"."break_glass_active_grant"() g) IS NULL
      OR "author_user_id" = (SELECT g.user_id FROM "public"."break_glass_active_grant"() g)
      OR EXISTS (
        SELECT 1 FROM "public"."skill_drafts" d
         WHERE d."team_id" = "skill_draft_queued_edits"."team_id" AND d."id" = "skill_draft_queued_edits"."draft_id"
           AND d."owner_user_id" = (SELECT g.user_id FROM "public"."break_glass_active_grant"() g)))
  );--> statement-breakpoint

-- A revision is a record of what was: only the squash may change it (its count and summary).
CREATE FUNCTION "public"."skill_draft_revisions_guard"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF (NEW.draft_id, NEW.rev, NEW.author_kind, NEW.author_user_id, NEW.run_id, NEW.files,
      NEW.restored_from, NEW.created_at)
     IS DISTINCT FROM
     (OLD.draft_id, OLD.rev, OLD.author_kind, OLD.author_user_id, OLD.run_id, OLD.files,
      OLD.restored_from, OLD.created_at) THEN
    RAISE EXCEPTION 'a draft revision does not change' USING ERRCODE = '55000';
  END IF;
  IF NEW.squashed < OLD.squashed THEN
    RAISE EXCEPTION 'a squash count only grows' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "skill_draft_revisions_guard" BEFORE UPDATE ON "skill_draft_revisions"
  FOR EACH ROW EXECUTE FUNCTION "public"."skill_draft_revisions_guard"();--> statement-breakpoint

-- Content is addressed by its hash: written once, never rewritten.
CREATE FUNCTION "public"."skill_draft_blobs_immutable"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION 'draft revision content is immutable' USING ERRCODE = '55000';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "skill_draft_blobs_immutable" BEFORE UPDATE OF "draft_id", "sha256", "text_content",
    "bytes", "size", "created_at"
  ON "skill_draft_blobs"
  FOR EACH ROW EXECUTE FUNCTION "public"."skill_draft_blobs_immutable"();

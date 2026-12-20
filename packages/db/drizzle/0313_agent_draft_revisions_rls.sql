-- KOBE-1030 (Agent builder AGB-1, spec docs/specs/agent-builder.md 5.2, 6.1): row security and
-- guards for the agent draft tables of 0311_agent_draft_revisions. Custom, so db:rebase keeps this
-- SQL as written. The tables are new and empty, so nothing is backfilled and FORCE RLS needs no
-- lifting.
--
-- Team tables (team agents' draft state): team isolation as in 0001_team_rls.sql, ENABLE + FORCE
-- RLS and the canonical policy. Who in the team reads or writes them is the server's decision (the
-- agent's editors: its creator and the team's admins). Break-glass (D10): the revisions, their
-- prompt texts and the held changes are copies of draft content, so a SELECT-only
-- break_glass_read policy shaped like the skill builder's twins (0287): a team grant reads them
-- all, a user grant those of agents the user created or the rows they wrote, a thread grant none.
-- agent_draft_thread_told holds a revision number and no content: the canonical policy only.
--
-- The site-wide twins (personal and gallery agents) have no RLS, like site_agents: the server
-- confines personal rows to their owner. Legal hold: no triggers; these are working copies of the
-- agent row, which holds are not defined over.

ALTER TABLE "team_agent_draft_revisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "team_agent_draft_revisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "team_agent_draft_revisions"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "break_glass_read" ON "team_agent_draft_revisions" FOR SELECT
  USING (
    "team_id" = (SELECT g.team_id FROM "public"."break_glass_active_grant"() g)
    AND (SELECT g.thread_id FROM "public"."break_glass_active_grant"() g) IS NULL
    AND ((SELECT g.user_id FROM "public"."break_glass_active_grant"() g) IS NULL
      OR "author_user_id" = (SELECT g.user_id FROM "public"."break_glass_active_grant"() g)
      OR EXISTS (
        SELECT 1 FROM "public"."team_agents" a
         WHERE a."team_id" = "team_agent_draft_revisions"."team_id" AND a."id" = "team_agent_draft_revisions"."agent_id"
           AND a."owner_user_id" = (SELECT g.user_id FROM "public"."break_glass_active_grant"() g)))
  );--> statement-breakpoint

ALTER TABLE "team_agent_draft_blobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "team_agent_draft_blobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "team_agent_draft_blobs"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "break_glass_read" ON "team_agent_draft_blobs" FOR SELECT
  USING (
    "team_id" = (SELECT g.team_id FROM "public"."break_glass_active_grant"() g)
    AND (SELECT g.thread_id FROM "public"."break_glass_active_grant"() g) IS NULL
    AND ((SELECT g.user_id FROM "public"."break_glass_active_grant"() g) IS NULL
      OR EXISTS (
        SELECT 1 FROM "public"."team_agents" a
         WHERE a."team_id" = "team_agent_draft_blobs"."team_id" AND a."id" = "team_agent_draft_blobs"."agent_id"
           AND a."owner_user_id" = (SELECT g.user_id FROM "public"."break_glass_active_grant"() g)))
  );--> statement-breakpoint

ALTER TABLE "team_agent_draft_held_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "team_agent_draft_held_changes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "team_agent_draft_held_changes"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "break_glass_read" ON "team_agent_draft_held_changes" FOR SELECT
  USING (
    "team_id" = (SELECT g.team_id FROM "public"."break_glass_active_grant"() g)
    AND (SELECT g.thread_id FROM "public"."break_glass_active_grant"() g) IS NULL
    AND ((SELECT g.user_id FROM "public"."break_glass_active_grant"() g) IS NULL
      OR "author_user_id" = (SELECT g.user_id FROM "public"."break_glass_active_grant"() g)
      OR EXISTS (
        SELECT 1 FROM "public"."team_agents" a
         WHERE a."team_id" = "team_agent_draft_held_changes"."team_id" AND a."id" = "team_agent_draft_held_changes"."agent_id"
           AND a."owner_user_id" = (SELECT g.user_id FROM "public"."break_glass_active_grant"() g)))
  );--> statement-breakpoint

ALTER TABLE "agent_draft_thread_told" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_draft_thread_told" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "agent_draft_thread_told"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint

-- A revision is a record of what was: only the squash may change it (its count and summary).
CREATE FUNCTION "public"."agent_draft_revisions_guard"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF (NEW.agent_id, NEW.rev, NEW.author_kind, NEW.author_user_id, NEW.run_id, NEW.fields,
      NEW.frontmatter, NEW.memory, NEW.prompt_sha256, NEW.scenarios, NEW.restored_from,
      NEW.created_at)
     IS DISTINCT FROM
     (OLD.agent_id, OLD.rev, OLD.author_kind, OLD.author_user_id, OLD.run_id, OLD.fields,
      OLD.frontmatter, OLD.memory, OLD.prompt_sha256, OLD.scenarios, OLD.restored_from,
      OLD.created_at) THEN
    RAISE EXCEPTION 'an agent draft revision does not change' USING ERRCODE = '55000';
  END IF;
  IF NEW.squashed < OLD.squashed THEN
    RAISE EXCEPTION 'a squash count only grows' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "team_agent_draft_revisions_guard" BEFORE UPDATE ON "team_agent_draft_revisions"
  FOR EACH ROW EXECUTE FUNCTION "public"."agent_draft_revisions_guard"();--> statement-breakpoint
CREATE TRIGGER "site_agent_draft_revisions_guard" BEFORE UPDATE ON "site_agent_draft_revisions"
  FOR EACH ROW EXECUTE FUNCTION "public"."agent_draft_revisions_guard"();--> statement-breakpoint

-- Content is addressed by its hash: written once, never rewritten.
CREATE FUNCTION "public"."agent_draft_blobs_immutable"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION 'agent draft revision content is immutable' USING ERRCODE = '55000';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "team_agent_draft_blobs_immutable"
  BEFORE UPDATE OF "agent_id", "sha256", "text_content", "size", "created_at"
  ON "team_agent_draft_blobs"
  FOR EACH ROW EXECUTE FUNCTION "public"."agent_draft_blobs_immutable"();--> statement-breakpoint
CREATE TRIGGER "site_agent_draft_blobs_immutable"
  BEFORE UPDATE OF "agent_id", "sha256", "text_content", "size", "created_at"
  ON "site_agent_draft_blobs"
  FOR EACH ROW EXECUTE FUNCTION "public"."agent_draft_blobs_immutable"();

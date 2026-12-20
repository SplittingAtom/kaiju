-- KOBE-1033 (Agent builder AGB-4, spec docs/specs/agent-builder.md 5.9, 6.1): row security and the
-- immutability guard for the Orbit checks of agent versions (0314_agent_version_checks). Custom, so
-- db:rebase keeps this SQL as written. The tables are new and empty: nothing to backfill.
--
-- team_agent_version_checks is a team table: ENABLE + FORCE RLS and the canonical policy of
-- 0001_team_rls.sql. No break-glass read: a check holds ids, scores and an admin's override reason,
-- no conversation or draft content. The site-wide twin has no RLS, like site_agent_versions (the
-- server confines personal rows to their owner); the app role may SELECT, INSERT and DELETE it
-- (tenancy grants), never UPDATE.

ALTER TABLE "team_agent_version_checks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "team_agent_version_checks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "team_agent_version_checks"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint

-- A check is a record of how a version was let out: never rewritten. Rows go with their version.
-- A change of team_id is left to RLS, whose WITH CHECK refuses every cross-team move with 42501
-- (the probe suite asserts that error, as for agent_versions_immutable).
CREATE FUNCTION "public"."agent_version_checks_immutable"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  -- Nested: PL/pgSQL may evaluate both operands, and the site twin has no team_id.
  IF TG_TABLE_NAME = 'team_agent_version_checks' THEN
    IF NEW.team_id IS DISTINCT FROM OLD.team_id THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'an agent version check does not change' USING ERRCODE = '55000';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "team_agent_version_checks_immutable" BEFORE UPDATE ON "team_agent_version_checks"
  FOR EACH ROW EXECUTE FUNCTION "public"."agent_version_checks_immutable"();--> statement-breakpoint
CREATE TRIGGER "site_agent_version_checks_immutable" BEFORE UPDATE ON "site_agent_version_checks"
  FOR EACH ROW EXECUTE FUNCTION "public"."agent_version_checks_immutable"();

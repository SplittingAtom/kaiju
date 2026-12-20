-- KOBE-1032 (Agent builder AGB-3, spec docs/specs/agent-builder.md 5.7, 6.1 rows 4-6): row
-- security, the scenario cap, legal-hold handling and the SQL-only thread objects for the tables of
-- 0312_agent_scenarios. Custom, so db:rebase keeps this SQL as written. The new tables are empty,
-- so nothing is backfilled and FORCE RLS needs no lifting.
--
-- Team isolation, as in 0001_team_rls.sql: ENABLE + FORCE RLS and the canonical policy on the
-- three team tables. Break-glass (D10): a SELECT-only break_glass_read policy shaped like the
-- skill eval tables' (0146): a team grant reads them, a user grant a team agent's scenarios when
-- the user created the agent and the runs (with their results) the user requested; a thread grant
-- none (an execution thread is a thread: the thread grant reads it through the thread tables'
-- own policies). site_agent_scenarios is site-wide (no team data): no RLS.

ALTER TABLE "team_agent_scenarios" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "team_agent_scenarios" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "team_agent_scenarios"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "break_glass_read" ON "team_agent_scenarios" FOR SELECT
  USING (
    "team_id" = (SELECT g.team_id FROM "public"."break_glass_active_grant"() g)
    AND (SELECT g.thread_id FROM "public"."break_glass_active_grant"() g) IS NULL
    AND ((SELECT g.user_id FROM "public"."break_glass_active_grant"() g) IS NULL
      OR EXISTS (
        SELECT 1 FROM "public"."team_agents" a
         WHERE a."team_id" = "team_agent_scenarios"."team_id" AND a."id" = "team_agent_scenarios"."agent_id"
           AND a."owner_user_id" = (SELECT g.user_id FROM "public"."break_glass_active_grant"() g)))
  );--> statement-breakpoint

ALTER TABLE "agent_scenario_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_scenario_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "agent_scenario_runs"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "break_glass_read" ON "agent_scenario_runs" FOR SELECT
  USING (
    "team_id" = (SELECT g.team_id FROM "public"."break_glass_active_grant"() g)
    AND (SELECT g.thread_id FROM "public"."break_glass_active_grant"() g) IS NULL
    AND ((SELECT g.user_id FROM "public"."break_glass_active_grant"() g) IS NULL
      OR "requested_by" = (SELECT g.user_id FROM "public"."break_glass_active_grant"() g))
  );--> statement-breakpoint

ALTER TABLE "agent_scenario_results" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_scenario_results" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "agent_scenario_results"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "break_glass_read" ON "agent_scenario_results" FOR SELECT
  USING (
    "team_id" = (SELECT g.team_id FROM "public"."break_glass_active_grant"() g)
    AND (SELECT g.thread_id FROM "public"."break_glass_active_grant"() g) IS NULL
    AND ((SELECT g.user_id FROM "public"."break_glass_active_grant"() g) IS NULL
      OR EXISTS (
        SELECT 1 FROM "public"."agent_scenario_runs" r
         WHERE r."team_id" = "agent_scenario_results"."team_id" AND r."id" = "agent_scenario_results"."scenario_run_id"
           AND r."requested_by" = (SELECT g.user_id FROM "public"."break_glass_active_grant"() g)))
  );--> statement-breakpoint

-- At most 25 scenarios per agent (spec 5.7). Concurrent inserts for one agent are serialized by a
-- transaction advisory lock on the agent, so two sessions never both pass at 24. Invoker rights:
-- RLS applies to the count of the team table (the agent's team is the one set).
CREATE FUNCTION "public"."agent_scenarios_cap"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  n integer;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.agent_id IS NOT DISTINCT FROM OLD.agent_id THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('kaiju.agent-scenarios:' || NEW.agent_id::text, 0));
  IF TG_TABLE_NAME = 'team_agent_scenarios' THEN
    SELECT count(*) INTO n FROM "public"."team_agent_scenarios" s
     WHERE s.team_id = NEW.team_id AND s.agent_id = NEW.agent_id;
  ELSE
    SELECT count(*) INTO n FROM "public"."site_agent_scenarios" s WHERE s.agent_id = NEW.agent_id;
  END IF;
  IF n >= 25 THEN
    RAISE EXCEPTION 'an agent has at most 25 scenarios' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'agent_scenarios_cap';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "team_agent_scenarios_cap" BEFORE INSERT OR UPDATE OF "agent_id" ON "team_agent_scenarios"
  FOR EACH ROW EXECUTE FUNCTION "public"."agent_scenarios_cap"();--> statement-breakpoint
CREATE TRIGGER "site_agent_scenarios_cap" BEFORE INSERT OR UPDATE OF "agent_id" ON "site_agent_scenarios"
  FOR EACH ROW EXECUTE FUNCTION "public"."agent_scenarios_cap"();--> statement-breakpoint

-- Legal hold (D18), as for skill eval runs (0146): a hold never refuses or shows itself; a purge's
-- delete of a held requester's run (or one of its results) is skipped silently; TRUNCATE is
-- refused while any hold is active.
CREATE FUNCTION "public"."agent_scenario_runs_keep_held"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM "public"."legal_hold_lock_shared"();
  IF "public"."legal_hold_covers"(OLD.team_id, OLD.requested_by) THEN
    RETURN NULL;
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "agent_scenario_runs_keep_held" BEFORE DELETE ON "agent_scenario_runs"
  FOR EACH ROW EXECUTE FUNCTION "public"."agent_scenario_runs_keep_held"();--> statement-breakpoint

CREATE FUNCTION "public"."agent_scenario_results_keep_held"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  requester uuid;
BEGIN
  PERFORM "public"."legal_hold_lock_shared"();
  SELECT r.requested_by INTO requester FROM "public"."agent_scenario_runs" r
   WHERE r.team_id = OLD.team_id AND r.id = OLD.scenario_run_id;
  -- The run row is gone only inside its own (unheld) cascade: then the result goes too.
  IF requester IS NOT NULL AND "public"."legal_hold_covers"(OLD.team_id, requester) THEN
    RETURN NULL;
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "agent_scenario_results_keep_held" BEFORE DELETE ON "agent_scenario_results"
  FOR EACH ROW EXECUTE FUNCTION "public"."agent_scenario_results_keep_held"();--> statement-breakpoint
CREATE TRIGGER "agent_scenario_runs_legal_hold_truncate" BEFORE TRUNCATE ON "agent_scenario_runs"
  FOR EACH STATEMENT EXECUTE FUNCTION "public"."legal_hold_refuse_truncate"();--> statement-breakpoint
CREATE TRIGGER "agent_scenario_results_legal_hold_truncate" BEFORE TRUNCATE ON "agent_scenario_results"
  FOR EACH STATEMENT EXECUTE FUNCTION "public"."legal_hold_refuse_truncate"();--> statement-breakpoint

-- A result's execution thread is one of its own team: (team_id, thread_id) → threads; deleting the
-- thread (retention) clears only thread_id.
ALTER TABLE "agent_scenario_results" ADD CONSTRAINT "agent_scenario_results_thread_fk"
  FOREIGN KEY ("team_id", "thread_id") REFERENCES "public"."threads" ("team_id", "id")
  ON DELETE SET NULL ("thread_id");--> statement-breakpoint

-- Threads (0312 added agent_scenario_run_id). The ADD COLUMN holds ACCESS EXCLUSIVE on threads
-- until the migration commits and every existing row has agent_scenario_run_id NULL, which passes
-- each constraint: NOT VALID with no VALIDATE (nothing scans threads). The index is IF NOT EXISTS:
-- on a large site, build it beforehand with CREATE INDEX CONCURRENTLY and this definition.
ALTER TABLE "threads" ADD CONSTRAINT "threads_agent_scenario_run_fk"
  FOREIGN KEY ("team_id", "agent_scenario_run_id") REFERENCES "public"."agent_scenario_runs" ("team_id", "id")
  ON DELETE SET NULL ("agent_scenario_run_id") NOT VALID;--> statement-breakpoint
-- A scenario execution thread is an eval thread (its own sandbox, never a member's send) of no
-- skill eval.
ALTER TABLE "threads" ADD CONSTRAINT "threads_agent_scenario_run"
  CHECK ("agent_scenario_run_id" IS NULL OR ("skill_eval" AND "skill_eval_run_id" IS NULL)) NOT VALID;--> statement-breakpoint
-- 0146: an eval thread is never a builder test thread. A scenario execution on the agent's draft
-- is one (agent set, no version: `threads_agent_pin` allows that only for is_test), so the rule
-- now exempts eval threads of no skill eval; that such a thread is created for a scenario run is
-- the trigger below's (a purge clears agent_scenario_run_id later, which must still pass). Every
-- existing row passed the old rule, which implies the new one: NOT VALID, as before.
ALTER TABLE "threads" DROP CONSTRAINT "threads_skill_eval_only";--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_skill_eval_only"
  CHECK (NOT ("skill_eval" AND ("skill_test" OR ("is_test" AND "skill_eval_run_id" IS NOT NULL)
    OR "project_id" IS NOT NULL))) NOT VALID;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "threads_agent_scenario_run_idx" ON "threads" ("team_id", "agent_scenario_run_id")
  WHERE "agent_scenario_run_id" IS NOT NULL;--> statement-breakpoint

-- A thread's scenario run is set when it is created and only ever cleared (the ON DELETE SET NULL
-- of its run): the runner, the resolver and the sandbox liveness check rely on it. An eval thread
-- is created as a builder test thread only for a scenario run, and no thread becomes or stops
-- being one later. Fires on INSERT and on an UPDATE that sets one of the two columns.
CREATE FUNCTION "public"."threads_agent_scenario_fixed"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.skill_eval AND NEW.is_test AND NEW.agent_scenario_run_id IS NULL THEN
      RAISE EXCEPTION 'an eval thread is a builder test thread only for a scenario run'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.agent_scenario_run_id IS NOT NULL
     AND NEW.agent_scenario_run_id IS DISTINCT FROM OLD.agent_scenario_run_id THEN
    RAISE EXCEPTION 'a scenario execution thread keeps its scenario run' USING ERRCODE = '55000';
  END IF;
  IF NEW.skill_eval AND NEW.is_test IS DISTINCT FROM OLD.is_test THEN
    RAISE EXCEPTION 'an eval thread never changes is_test' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "threads_agent_scenario_fixed"
  BEFORE INSERT OR UPDATE OF "agent_scenario_run_id", "is_test" ON "threads"
  FOR EACH ROW EXECUTE FUNCTION "public"."threads_agent_scenario_fixed"();--> statement-breakpoint

-- A result's thread is an execution thread of the same scenario run (never a member's chat). A
-- missing thread is left to the foreign key; clearing thread_id (ON DELETE SET NULL) passes.
CREATE FUNCTION "public"."agent_scenario_results_thread"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  t record;
BEGIN
  IF NEW.thread_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT th.skill_eval, th.agent_scenario_run_id INTO t FROM "public"."threads" th
   WHERE th.team_id = NEW.team_id AND th.id = NEW.thread_id;
  IF FOUND AND NOT (t.skill_eval AND t.agent_scenario_run_id IS NOT DISTINCT FROM NEW.scenario_run_id) THEN
    RAISE EXCEPTION 'a scenario result''s thread is an execution thread of its own scenario run'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "agent_scenario_results_thread" BEFORE INSERT OR UPDATE OF "thread_id", "scenario_run_id"
  ON "agent_scenario_results" FOR EACH ROW EXECUTE FUNCTION "public"."agent_scenario_results_thread"();

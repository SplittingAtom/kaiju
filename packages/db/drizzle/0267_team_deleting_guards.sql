-- KOBE-792 (DW-5, spec delete-workspace §5.7 "Guard change", D9, §6): the immutable and
-- append-only guards on team tables also let a DELETE through while the row's own Workspace is in
-- state `deleting`, so the deletion job can remove those rows table by table under RLS. Custom, so
-- db:rebase keeps this SQL as written.
--
-- `kobe_team_deleting(team)` reads the site-wide `teams` row only (invoker rights, pinned
-- search_path; no team table, no team setting). Only the `teams` guard trigger (0266) can set
-- `deleting`, and only after approval, the grace period and the hold check, so the app role cannot
-- use this to rewrite history in a live Workspace; RLS still confines every DELETE to the active
-- team, so a Workspace in `deleting` widens nothing for another team's rows (probe cases in
-- team-deleting-guards.db.test.ts).
--
-- Each guard trigger is split in two instead of rewriting its function: the existing trigger keeps
-- its name, function and every non-DELETE event (UPDATE, and INSERT for model_spend_daily), so
-- UPDATE stays refused exactly as before; a new `<name>_delete` trigger runs the same function on
-- DELETE, skipped by its WHEN clause while the row's Workspace is deleting. The functions stay
-- unchanged (they are shared with site-wide version tables, and run_usage's names the retention
-- setting, which only 0239 may name). Not touched: the KH001 legal-hold guards (a hold placed
-- during `deleting` still refuses, D10), the hold-copy triggers (`*_keep_held`,
-- `*_keep_deleted`, `answer_feedback_keep_cleared`: they never refuse, they keep copies under a
-- hold), the run-record prune guard, and the site-wide audit_log guard.
CREATE FUNCTION "public"."kobe_team_deleting"(team uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY INVOKER
  SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM "public"."teams" t WHERE t.id = team AND t.state = 'deleting')
$$;--> statement-breakpoint

-- run_usage (0045, 0239): append-only.
DROP TRIGGER "run_usage_append_only" ON "run_usage";--> statement-breakpoint
CREATE TRIGGER "run_usage_append_only" BEFORE UPDATE ON "run_usage"
  FOR EACH ROW EXECUTE FUNCTION "kobe_run_usage_append_only"();--> statement-breakpoint
CREATE TRIGGER "run_usage_append_only_delete" BEFORE DELETE ON "run_usage"
  FOR EACH ROW WHEN (NOT "public"."kobe_team_deleting"(OLD.team_id))
  EXECUTE FUNCTION "kobe_run_usage_append_only"();--> statement-breakpoint

-- model_spend_daily (0047): kept by the run_usage trigger only.
DROP TRIGGER "model_spend_daily_guard" ON "model_spend_daily";--> statement-breakpoint
CREATE TRIGGER "model_spend_daily_guard" BEFORE INSERT OR UPDATE ON "model_spend_daily"
  FOR EACH ROW EXECUTE FUNCTION "kobe_spend_guard"();--> statement-breakpoint
CREATE TRIGGER "model_spend_daily_guard_delete" BEFORE DELETE ON "model_spend_daily"
  FOR EACH ROW WHEN (NOT "public"."kobe_team_deleting"(OLD.team_id))
  EXECUTE FUNCTION "kobe_spend_guard"();--> statement-breakpoint

-- team_agent_versions (0020): published versions are immutable.
DROP TRIGGER "team_agent_versions_immutable" ON "team_agent_versions";--> statement-breakpoint
CREATE TRIGGER "team_agent_versions_immutable" BEFORE UPDATE ON "team_agent_versions"
  FOR EACH ROW EXECUTE FUNCTION "agent_versions_immutable"();--> statement-breakpoint
CREATE TRIGGER "team_agent_versions_immutable_delete" BEFORE DELETE ON "team_agent_versions"
  FOR EACH ROW WHEN (NOT "public"."kobe_team_deleting"(OLD.team_id))
  EXECUTE FUNCTION "agent_versions_immutable"();--> statement-breakpoint

-- team_skill_versions (0051): uploaded versions are immutable.
DROP TRIGGER "team_skill_versions_immutable" ON "team_skill_versions";--> statement-breakpoint
CREATE TRIGGER "team_skill_versions_immutable" BEFORE UPDATE ON "team_skill_versions"
  FOR EACH ROW EXECUTE FUNCTION "skill_versions_immutable"();--> statement-breakpoint
CREATE TRIGGER "team_skill_versions_immutable_delete" BEFORE DELETE ON "team_skill_versions"
  FOR EACH ROW WHEN (NOT "public"."kobe_team_deleting"(OLD.team_id))
  EXECUTE FUNCTION "skill_versions_immutable"();--> statement-breakpoint

-- semantic_memory_item_versions (0217, 0222, 0230): only non-current versions no run used are
-- pruned; the embedding refresh and the KH001 scrub check stay on the UPDATE trigger.
DROP TRIGGER "semantic_memory_item_versions_immutable" ON "semantic_memory_item_versions";--> statement-breakpoint
CREATE TRIGGER "semantic_memory_item_versions_immutable"
  BEFORE UPDATE ON "semantic_memory_item_versions"
  FOR EACH ROW EXECUTE FUNCTION "semantic_memory_versions_immutable"();--> statement-breakpoint
CREATE TRIGGER "semantic_memory_item_versions_immutable_delete"
  BEFORE DELETE ON "semantic_memory_item_versions"
  FOR EACH ROW WHEN (NOT "public"."kobe_team_deleting"(OLD.team_id))
  EXECUTE FUNCTION "semantic_memory_versions_immutable"();

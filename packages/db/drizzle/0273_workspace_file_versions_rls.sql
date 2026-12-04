-- KOBE-876 (HTML iteration spec HI4, HI5): team isolation, the run key, the legal-hold guard and
-- immutability for workspace_file_versions (0272). Custom, so db:rebase keeps this SQL as written.
-- The table is new and empty: nothing here scans or rewrites existing data.
--
-- Team isolation: the canonical policy (no break_glass_read: workspace_files has none either).
-- Run key: a committed proposal's version names its run and tool call while the run exists;
-- deleting the run (thread retention, Workspace deletion) clears run_id (drizzle cannot express
-- ON DELETE SET NULL (column)), and the update trigger below clears tool_call_id with it.
-- Legal hold: deleting a version, or TRUNCATE, is refused while a hold covers the member (the
-- retention sweep, offboarding and workspace collection skip held members first).
-- Immutable: history is never rewritten (a restore writes a new version). Only the run key's
-- SET NULL may change a row (run_id cleared from inside the foreign key's action, trigger depth
-- above 1; a direct UPDATE is refused); team_id is left to RLS and the foreign keys (as for
-- workspace_file_hold_history).
-- Object key: blob_key must lie in the row's own team key space (`<prefix>teams/<team_id>/...`,
-- the first `teams/` segment of the key) and contain no `..`, so a row can never keep alive or
-- name another team's objects.

ALTER TABLE "workspace_file_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace_file_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "workspace_file_versions"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "workspace_file_versions" ADD CONSTRAINT "workspace_file_versions_blob_key_team"
  CHECK (strpos("blob_key", '..') = 0
    AND strpos("blob_key", 'teams/') > 0
    AND (strpos("blob_key", 'teams/') = 1
         OR substr("blob_key", strpos("blob_key", 'teams/') - 1, 1) = '/')
    AND substr("blob_key", strpos("blob_key", 'teams/'), 43) = 'teams/' || "team_id"::text || '/');--> statement-breakpoint
ALTER TABLE "workspace_file_versions" ADD CONSTRAINT "workspace_file_versions_run_fk"
  FOREIGN KEY ("team_id", "run_id") REFERENCES "public"."runs" ("team_id", "id")
  ON DELETE SET NULL ("run_id");--> statement-breakpoint

CREATE FUNCTION "public"."workspace_file_versions_legal_hold_guard"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM "public"."legal_hold_lock_shared"();
  IF EXISTS (
    SELECT 1 FROM (SELECT DISTINCT d.team_id, d.user_id FROM gone d) g
    WHERE "public"."legal_hold_covers"(g.team_id, g.user_id)) THEN
    RAISE EXCEPTION 'workspace file versions under legal hold cannot be deleted' USING ERRCODE = 'KH001';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "workspace_file_versions_legal_hold" AFTER DELETE ON "workspace_file_versions"
  REFERENCING OLD TABLE AS gone
  FOR EACH STATEMENT EXECUTE FUNCTION "public"."workspace_file_versions_legal_hold_guard"();--> statement-breakpoint
CREATE TRIGGER "workspace_file_versions_legal_hold_truncate" BEFORE TRUNCATE ON "workspace_file_versions"
  FOR EACH STATEMENT EXECUTE FUNCTION "public"."legal_hold_refuse_truncate"();--> statement-breakpoint

CREATE FUNCTION "public"."workspace_file_versions_immutable"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  -- Clearing run_id clears the tool call with it, and only the run key's SET NULL may do it: that
  -- action runs as a trigger, so this one fires at depth 2; a direct UPDATE is at depth 1.
  IF NEW.run_id IS NULL AND OLD.run_id IS NOT NULL THEN
    IF pg_trigger_depth() < 2 THEN
      RAISE EXCEPTION 'workspace file versions are immutable' USING ERRCODE = '55000';
    END IF;
    IF NEW.tool_call_id IS NOT DISTINCT FROM OLD.tool_call_id THEN
      NEW.tool_call_id := NULL;
    END IF;
  END IF;
  IF (NEW.id, NEW.user_id, NEW.path, NEW.version, NEW.sha256, NEW.blob_key, NEW.size, NEW.origin,
      NEW.summary, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.path, OLD.version, OLD.sha256, OLD.blob_key, OLD.size, OLD.origin,
      OLD.summary, OLD.created_at)
     OR (NEW.run_id IS NOT NULL AND NEW.run_id IS DISTINCT FROM OLD.run_id)
     OR (NEW.tool_call_id IS NOT NULL AND NEW.tool_call_id IS DISTINCT FROM OLD.tool_call_id) THEN
    RAISE EXCEPTION 'workspace file versions are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "workspace_file_versions_immutable" BEFORE UPDATE ON "workspace_file_versions"
  FOR EACH ROW EXECUTE FUNCTION "public"."workspace_file_versions_immutable"();

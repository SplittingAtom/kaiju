-- KOBE-788 (DW-1, spec delete-workspace §5.1, §5.2, §5.6, D2, D18, D22, D23): the rules of a
-- Workspace's deletion, enforced on `teams` for every writer. Custom, so db:rebase keeps this SQL
-- as written. The app role keeps UPDATE on `teams` (rename), so this trigger, not the server, is
-- the boundary. Everything is SECURITY INVOKER with a pinned search_path, and reads only site-wide
-- tables (teams, site_settings, site_roles, users, legal_holds, site_legal_holds): no team table,
-- so no cross-team read path. It never sets the team setting.
--
-- States: active → (request) → pending_deletion → deleting → deleted. A request is a row state:
-- `deletion_requested_*` set while `state` stays active, cleared again by a denial or withdrawal;
-- cancel takes pending_deletion back to active with every deletion field cleared. Clearing is the
-- safe direction, so the database does not check who did it (the audit event records it, as for
-- a cancelled legal-hold release). `deleting` only goes on to `deleted`; `deleted` is final; `id`
-- never changes; the slug changes only while active and when the tombstone releases it (§5.14).
--
-- The approval rule is the Site setting `workspace_deletion_rule` (default `two_admins`; or
-- `owner_only`), read when the request is made and stored on it (`deletion_rule`), so a later
-- change does not alter a pending request. two_admins: an active site admin requests; a second
-- one approves; when no other active site admin exists the requester approves, flagged
-- `deletion_self_approved` (as legal holds, D10). owner_only: the active Site owner requests and
-- approves. A renewed confirmation (after a hold released during the grace period) is given by a
-- person the stored rule allows. The ids written are asserted by the writer, as for legal holds;
-- the session-bound server authenticates them.
--
-- Blockers, checked at the request and again at approval: the Registry team; the last
-- non-Registry Workspace still active (Q9; the survivors are locked FOR SHARE, so it holds under
-- every isolation level); any requested or active legal hold on the Workspace, on a member
-- in it, or Site-wide (§5.6). `deleting` is refused before `delete_after` (approval + the grace period,
-- 30 days, Q1), while such a hold exists, and while a hold released after the last confirmation (or the
-- approval) has not been confirmed again; it takes the legal-hold lock shared first, as purges do.

CREATE FUNCTION "public"."workspace_deletion_rule"() RETURNS text
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE
  v text;
BEGIN
  SELECT s.value INTO v FROM "public"."site_settings" s WHERE s.key = 'workspace_deletion_rule';
  IF v IS NULL THEN
    RETURN 'two_admins';
  END IF;
  IF v NOT IN ('two_admins', 'owner_only') THEN
    RAISE EXCEPTION 'unknown workspace deletion rule %', v USING ERRCODE = '23514';
  END IF;
  RETURN v;
END;
$$;--> statement-breakpoint

-- The setting takes only the two rules (who may change it, the Site owner, is checked by the
-- server and setWorkspaceDeletionRule(); the change is audited there).
CREATE FUNCTION "public"."site_settings_workspace_deletion_rule"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.key = 'workspace_deletion_rule' AND NEW.value NOT IN ('two_admins', 'owner_only') THEN
    RAISE EXCEPTION 'the workspace deletion rule is two_admins or owner_only' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "site_settings_workspace_deletion_rule" BEFORE INSERT OR UPDATE ON "site_settings"
  FOR EACH ROW EXECUTE FUNCTION "public"."site_settings_workspace_deletion_rule"();--> statement-breakpoint

-- An active (not deactivated) Site owner.
CREATE FUNCTION "public"."workspace_deletion_is_site_owner"(who uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM "public"."site_roles" r JOIN "public"."users" u ON u.id = r.user_id
    WHERE r.user_id = who AND r.role = 'owner' AND u.deactivated_at IS NULL)
$$;--> statement-breakpoint

-- Whether `who` may request, approve or confirm under `rule`.
CREATE FUNCTION "public"."workspace_deletion_may_act"(rule text, who uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT who IS NOT NULL AND CASE rule
    WHEN 'owner_only' THEN "public"."workspace_deletion_is_site_owner"(who)
    ELSE "public"."break_glass_is_site_admin"(who)
  END
$$;--> statement-breakpoint

-- A requested or active hold covering the Workspace: on it, on a member in it, or Site-wide.
CREATE FUNCTION "public"."workspace_hold_blocks"(team uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
      SELECT 1 FROM "public"."legal_holds" h
      WHERE h.team_id = team AND h.status IN ('pending', 'active'))
    OR EXISTS (
      SELECT 1 FROM "public"."site_legal_holds" s WHERE s.status IN ('pending', 'active'))
$$;--> statement-breakpoint

-- A hold covering the Workspace released after `since` (it was in force during the grace period).
CREATE FUNCTION "public"."workspace_hold_released_since"(team uuid, since timestamptz) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
      SELECT 1 FROM "public"."legal_holds" h
      WHERE h.team_id = team AND h.status = 'released' AND h.released_at > since)
    OR EXISTS (
      SELECT 1 FROM "public"."site_legal_holds" s
      WHERE s.status = 'released' AND s.released_at > since)
$$;--> statement-breakpoint

-- Refuses a Workspace that cannot enter deletion (request and approval).
CREATE FUNCTION "public"."workspace_deletion_check_blockers"(team uuid, is_registry boolean) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF is_registry THEN
    RAISE EXCEPTION 'the Registry team cannot be deleted' USING ERRCODE = '55000';
  END IF;
  -- Serialises the last-Workspace check: a second approval waits, then sees the first one.
  PERFORM pg_advisory_xact_lock(hashtextextended('kaiju.workspace_deletion', 0));
  -- Review M1: lock the survivors FOR SHARE (it conflicts with a concurrent state UPDATE), in id
  -- order. READ COMMITTED re-checks each locked row's state, so one that left `active` meanwhile
  -- no longer counts; REPEATABLE READ and SERIALIZABLE fail with 40001 when a row changed after
  -- their snapshot. Either way the last active Workspace is never approved away. Two approvals
  -- that each hold their own row may deadlock instead (40P01): one rolls back, still safe.
  PERFORM 1 FROM "public"."teams" o
    WHERE o.id <> team AND NOT o.registry AND o.state = 'active'
    ORDER BY o.id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the last workspace of the Site cannot be deleted' USING ERRCODE = '55000';
  END IF;
  PERFORM "public"."legal_hold_lock_shared"();
  IF "public"."workspace_hold_blocks"(team) THEN
    RAISE EXCEPTION 'a legal hold covers this workspace' USING ERRCODE = 'KH001';
  END IF;
END;
$$;--> statement-breakpoint

-- The grace period (Q1: 30 days). For a test install (spec §8 item 1) the database owner or a
-- superuser may shorten it with `ALTER DATABASE <db> SET kaiju.workspace_deletion_grace =
-- '<interval>'` (coordinator decision, KOBE-788). Only that database-level default counts: it is
-- read from pg_db_role_setting (database row, no role), never through current_setting(), so a
-- session SET or a role default the app role can write is ignored, and the app role (not the
-- database owner) cannot ALTER DATABASE. Read at approval, so it applies at once; below one minute
-- it is clamped to one minute; a value that is not an interval refuses the approval. No API, CLI
-- or chart value sets it. A non-default grace raises a WARNING (server log) at request and approval.
CREATE FUNCTION "public"."workspace_deletion_grace"() RETURNS interval
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE
  raw text;
  grace interval;
BEGIN
  SELECT substr(c, length('kaiju.workspace_deletion_grace=') + 1) INTO raw
    FROM pg_catalog.pg_db_role_setting s
    JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase,
         unnest(s.setconfig) AS c
   WHERE d.datname = current_database() AND s.setrole = 0
     AND c LIKE 'kaiju.workspace\_deletion\_grace=%'
   LIMIT 1;
  IF raw IS NULL THEN
    RETURN interval '30 days';
  END IF;
  BEGIN
    grace := raw::interval;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'kaiju.workspace_deletion_grace is not an interval: %', raw USING ERRCODE = '22023';
  END;
  RETURN greatest(grace, interval '1 minute');
END;
$$;--> statement-breakpoint

CREATE FUNCTION "public"."teams_deletion_guard"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  rule text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'active' OR NEW.deletion_requested_by IS NOT NULL
       OR NEW.deletion_requested_at IS NOT NULL OR NEW.deletion_reason IS NOT NULL
       OR NEW.deletion_rule IS NOT NULL OR NEW.deletion_approved_by IS NOT NULL
       OR NEW.deletion_approved_at IS NOT NULL OR NEW.deletion_self_approved
       OR NEW.delete_after IS NOT NULL OR NEW.deletion_confirmed_by IS NOT NULL
       OR NEW.deletion_confirmed_at IS NOT NULL OR NEW.deletion_started_at IS NOT NULL
       OR NEW.deleted_at IS NOT NULL OR NEW.deletion_progress IS NOT NULL
       OR NEW.deletion_summary IS NOT NULL THEN
      RAISE EXCEPTION 'a workspace starts active, with no deletion request' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW IS NOT DISTINCT FROM OLD THEN
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'a workspace id never changes' USING ERRCODE = '55000';
  END IF;
  IF OLD.state = 'deleted' THEN
    RAISE EXCEPTION 'a deleted workspace is final' USING ERRCODE = '55000';
  END IF;
  IF NEW.slug IS DISTINCT FROM OLD.slug
     AND NOT (OLD.state = 'active' AND NEW.state = 'active')
     AND NOT (OLD.state = 'deleting' AND NEW.state = 'deleted') THEN
    RAISE EXCEPTION 'a workspace in deletion keeps its slug' USING ERRCODE = '55000';
  END IF;

  -- ── active → active: an ordinary update, a request, or a denial / withdrawal ──
  IF OLD.state = 'active' AND NEW.state = 'active' THEN
    IF (NEW.deletion_approved_by, NEW.deletion_approved_at, NEW.deletion_self_approved, NEW.delete_after,
        NEW.deletion_confirmed_by, NEW.deletion_confirmed_at, NEW.deletion_started_at, NEW.deleted_at,
        NEW.deletion_progress, NEW.deletion_summary)
       IS DISTINCT FROM (NULL::uuid, NULL::timestamptz, false, NULL::timestamptz,
        NULL::uuid, NULL::timestamptz, NULL::timestamptz, NULL::timestamptz, NULL::jsonb, NULL::jsonb) THEN
      RAISE EXCEPTION 'an active workspace has no approved deletion' USING ERRCODE = '55000';
    END IF;
    IF (NEW.deletion_requested_by, NEW.deletion_requested_at, NEW.deletion_reason, NEW.deletion_rule)
       IS NOT DISTINCT FROM (OLD.deletion_requested_by, OLD.deletion_requested_at, OLD.deletion_reason, OLD.deletion_rule) THEN
      RETURN NEW;
    END IF;
    IF OLD.deletion_requested_by IS NULL AND NEW.deletion_requested_by IS NOT NULL THEN
      rule := "public"."workspace_deletion_rule"();
      IF NOT "public"."workspace_deletion_may_act"(rule, NEW.deletion_requested_by) THEN
        IF rule = 'owner_only' THEN
          RAISE EXCEPTION 'only the Site owner can request a workspace deletion' USING ERRCODE = '42501';
        END IF;
        RAISE EXCEPTION 'only an active site admin can request a workspace deletion' USING ERRCODE = '42501';
      END IF;
      IF NEW.deletion_reason IS NULL OR btrim(NEW.deletion_reason) = '' THEN
        RAISE EXCEPTION 'a workspace deletion request needs a reason' USING ERRCODE = '23514';
      END IF;
      PERFORM "public"."workspace_deletion_check_blockers"(OLD.id, OLD.registry);
      IF "public"."workspace_deletion_grace"() <> interval '30 days' THEN
        RAISE WARNING 'workspace % deletion requested under a non-default grace period of %',
          OLD.id, "public"."workspace_deletion_grace"();
      END IF;
      NEW.deletion_rule := rule;
      NEW.deletion_requested_at := now();
      RETURN NEW;
    END IF;
    IF OLD.deletion_requested_by IS NOT NULL AND NEW.deletion_requested_by IS NULL AND NEW.deletion_requested_at IS NULL
       AND NEW.deletion_reason IS NULL AND NEW.deletion_rule IS NULL THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a workspace deletion request cannot be changed; withdraw it and ask again'
      USING ERRCODE = '55000';
  END IF;

  -- ── active → pending_deletion: the approval ──
  IF OLD.state = 'active' AND NEW.state = 'pending_deletion' THEN
    IF OLD.deletion_requested_by IS NULL THEN
      RAISE EXCEPTION 'a workspace deletion must be requested before it is approved' USING ERRCODE = '55000';
    END IF;
    IF (NEW.deletion_requested_by, NEW.deletion_requested_at, NEW.deletion_reason, NEW.deletion_rule)
       IS DISTINCT FROM (OLD.deletion_requested_by, OLD.deletion_requested_at, OLD.deletion_reason, OLD.deletion_rule)
       OR (NEW.deletion_confirmed_by, NEW.deletion_confirmed_at, NEW.deletion_started_at, NEW.deleted_at,
           NEW.deletion_progress, NEW.deletion_summary)
       IS DISTINCT FROM (NULL::uuid, NULL::timestamptz, NULL::timestamptz, NULL::timestamptz,
           NULL::jsonb, NULL::jsonb) THEN
      RAISE EXCEPTION 'an approval only sets the approver' USING ERRCODE = '55000';
    END IF;
    -- Review L1: the requester must still be someone the rule allows (else withdraw, ask again).
    IF NOT "public"."workspace_deletion_may_act"(OLD.deletion_rule, OLD.deletion_requested_by) THEN
      RAISE EXCEPTION 'the requester may no longer request this workspace deletion; withdraw it and ask again'
        USING ERRCODE = '42501';
    END IF;
    IF OLD.deletion_rule = 'owner_only' THEN
      IF NOT "public"."workspace_deletion_may_act"('owner_only', NEW.deletion_approved_by) THEN
        RAISE EXCEPTION 'only the Site owner can approve this workspace deletion' USING ERRCODE = '42501';
      END IF;
      NEW.deletion_self_approved := false;
    ELSE
      PERFORM "public"."break_glass_lock_admin_set"();
      IF NOT "public"."workspace_deletion_may_act"('two_admins', NEW.deletion_approved_by) THEN
        RAISE EXCEPTION 'only an active site admin can approve a workspace deletion' USING ERRCODE = '42501';
      END IF;
      IF NEW.deletion_approved_by = OLD.deletion_requested_by THEN
        IF "public"."legal_hold_other_admin_exists"(OLD.deletion_requested_by, NULL) THEN
          RAISE EXCEPTION 'a second site admin must approve this workspace deletion' USING ERRCODE = '42501';
        END IF;
        NEW.deletion_self_approved := true;
      ELSE
        NEW.deletion_self_approved := false;
      END IF;
    END IF;
    PERFORM "public"."workspace_deletion_check_blockers"(OLD.id, OLD.registry);
    NEW.deletion_approved_at := now();
    NEW.delete_after := now() + "public"."workspace_deletion_grace"();
    IF NEW.delete_after <> now() + interval '30 days' THEN
      RAISE WARNING 'workspace % deletion approved under a non-default grace period: deleted after %',
        OLD.id, NEW.delete_after;
    END IF;
    RETURN NEW;
  END IF;

  -- ── pending_deletion → active: cancel (any site admin, checked by the server; safe direction) ──
  IF OLD.state = 'pending_deletion' AND NEW.state = 'active' THEN
    IF (NEW.deletion_requested_by, NEW.deletion_requested_at, NEW.deletion_reason, NEW.deletion_rule,
        NEW.deletion_approved_by, NEW.deletion_approved_at, NEW.deletion_self_approved, NEW.delete_after,
        NEW.deletion_confirmed_by, NEW.deletion_confirmed_at, NEW.deletion_started_at, NEW.deleted_at,
        NEW.deletion_progress, NEW.deletion_summary)
       IS DISTINCT FROM (NULL::uuid, NULL::timestamptz, NULL::text, NULL::text,
        NULL::uuid, NULL::timestamptz, false, NULL::timestamptz,
        NULL::uuid, NULL::timestamptz, NULL::timestamptz, NULL::timestamptz, NULL::jsonb, NULL::jsonb) THEN
      RAISE EXCEPTION 'a cancelled workspace deletion clears every deletion field' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  -- From here on the request and the approval never change.
  IF (NEW.deletion_requested_by, NEW.deletion_requested_at, NEW.deletion_reason, NEW.deletion_rule,
      NEW.deletion_approved_by, NEW.deletion_approved_at, NEW.deletion_self_approved, NEW.delete_after)
     IS DISTINCT FROM (OLD.deletion_requested_by, OLD.deletion_requested_at, OLD.deletion_reason, OLD.deletion_rule,
      OLD.deletion_approved_by, OLD.deletion_approved_at, OLD.deletion_self_approved, OLD.delete_after) THEN
    RAISE EXCEPTION 'an approved workspace deletion cannot be changed' USING ERRCODE = '55000';
  END IF;

  -- ── same state in pending_deletion or deleting: progress, renames, a renewed confirmation ──
  IF OLD.state IN ('pending_deletion', 'deleting') AND NEW.state = OLD.state THEN
    IF (NEW.deletion_started_at, NEW.deleted_at)
       IS DISTINCT FROM (OLD.deletion_started_at, OLD.deleted_at)
       OR (OLD.state = 'pending_deletion'
           AND (NEW.deletion_progress, NEW.deletion_summary) IS DISTINCT FROM (NULL::jsonb, NULL::jsonb)) THEN
      RAISE EXCEPTION 'only the deletion job records its progress' USING ERRCODE = '55000';
    END IF;
    IF (NEW.deletion_confirmed_by, NEW.deletion_confirmed_at) IS DISTINCT FROM (OLD.deletion_confirmed_by, OLD.deletion_confirmed_at) THEN
      IF NOT "public"."workspace_deletion_may_act"(OLD.deletion_rule, NEW.deletion_confirmed_by) THEN
        IF OLD.deletion_rule = 'owner_only' THEN
          RAISE EXCEPTION 'only the Site owner can confirm this workspace deletion' USING ERRCODE = '42501';
        END IF;
        RAISE EXCEPTION 'only an active site admin can confirm a workspace deletion' USING ERRCODE = '42501';
      END IF;
      PERFORM "public"."legal_hold_lock_shared"();
      IF "public"."workspace_hold_blocks"(OLD.id) THEN
        RAISE EXCEPTION 'a legal hold covers this workspace' USING ERRCODE = 'KH001';
      END IF;
      NEW.deletion_confirmed_at := now();
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.deletion_confirmed_by, NEW.deletion_confirmed_at) IS DISTINCT FROM (OLD.deletion_confirmed_by, OLD.deletion_confirmed_at) THEN
    RAISE EXCEPTION 'a confirmation changes nothing else' USING ERRCODE = '55000';
  END IF;

  -- ── pending_deletion → deleting: the deletion job starts ──
  IF OLD.state = 'pending_deletion' AND NEW.state = 'deleting' THEN
    IF NEW.deleted_at IS NOT NULL OR NEW.deletion_summary IS NOT NULL THEN
      RAISE EXCEPTION 'a workspace deletion starts with nothing deleted' USING ERRCODE = '55000';
    END IF;
    IF now() < OLD.delete_after THEN
      RAISE EXCEPTION 'the grace period of this workspace deletion ends at %', OLD.delete_after
        USING ERRCODE = '55000';
    END IF;
    PERFORM "public"."legal_hold_lock_shared"();
    IF "public"."workspace_hold_blocks"(OLD.id) THEN
      RAISE EXCEPTION 'a legal hold covers this workspace' USING ERRCODE = 'KH001';
    END IF;
    IF "public"."workspace_hold_released_since"(
         OLD.id, COALESCE(OLD.deletion_confirmed_at, OLD.deletion_approved_at)) THEN
      RAISE EXCEPTION 'a legal hold was released since this workspace deletion was approved; confirm it again'
        USING ERRCODE = '55000';
    END IF;
    NEW.deletion_started_at := now();
    RETURN NEW;
  END IF;

  -- ── deleting → deleted: the tombstone ──
  IF OLD.state = 'deleting' AND NEW.state = 'deleted' THEN
    IF NEW.deletion_started_at IS DISTINCT FROM OLD.deletion_started_at THEN
      RAISE EXCEPTION 'an approved workspace deletion cannot be changed' USING ERRCODE = '55000';
    END IF;
    -- Review L2: a backstop for the job's own halt (§5.6): no tombstone while a hold covers it.
    PERFORM "public"."legal_hold_lock_shared"();
    IF "public"."workspace_hold_blocks"(OLD.id) THEN
      RAISE EXCEPTION 'a legal hold covers this workspace' USING ERRCODE = 'KH001';
    END IF;
    NEW.deleted_at := now();
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'a workspace cannot go from % to %', OLD.state, NEW.state USING ERRCODE = '55000';
END;
$$;--> statement-breakpoint

CREATE TRIGGER "teams_deletion_guard" BEFORE INSERT OR UPDATE ON "teams"
  FOR EACH ROW EXECUTE FUNCTION "public"."teams_deletion_guard"();

-- KOBE-796 (DW-9, spec delete-workspace §5.10, §5.14; review g164 L5): break-glass and Workspace
-- deletion. Custom, so db:rebase keeps this SQL as written. break_glass_grants_guard() as 0091 left
-- it, with three additions:
--   1. A grant still open (pending, or approved) on a Workspace in `deleting` may be revoked by the
--      system (decided_by NULL): the deletion job's settlement step ends access to what is left
--      once every row is gone. `kobe_team_deleting` (0267) reads the site-wide teams row only;
--      only the teams guard (0266) sets `deleting`, after approval, the grace period and the hold
--      check, so the app role cannot use this on a live Workspace. Revoking stays the safe
--      direction: it never grants anything.
--   2. A Workspace in state `deleted` takes no new request, and
--   3. no pending request on one is approved: nothing is left to read.
-- Grants stay readable and approvable while the Workspace is pending deletion or deleting (a hold
-- halts a deletion and may need break-glass on what it keeps). Invoker rights, pinned
-- search_path, no team table and no team setting, as before.
CREATE OR REPLACE FUNCTION public.break_glass_grants_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Every grant starts as a pending request; the database stamps its times.
    IF NEW.status <> 'pending' OR NEW.approver_id IS NOT NULL OR NEW.self_approved
       OR NEW.decided_at IS NOT NULL OR NEW.decided_by IS NOT NULL OR NEW.starts_at IS NOT NULL
       OR NEW.expires_at IS NOT NULL OR NEW.ended_at IS NOT NULL THEN
      RAISE EXCEPTION 'break-glass grants start as pending requests' USING ERRCODE = '55000';
    END IF;
    IF NOT "public"."break_glass_is_site_admin"(NEW.admin_id) THEN
      RAISE EXCEPTION 'only a site admin can request break-glass' USING ERRCODE = '42501';
    END IF;
    -- KOBE-796: a deleted Workspace has nothing left to read.
    IF EXISTS (SELECT 1 FROM "public"."teams" t WHERE t.id = NEW.team_id AND t.state = 'deleted') THEN
      RAISE EXCEPTION 'the workspace was deleted' USING ERRCODE = '55000';
    END IF;
    NEW.requested_at := now();
    NEW.request_expires_at := now() + interval '24 hours';
    RETURN NEW;
  END IF;

  -- What was asked for never changes.
  IF (NEW.id, NEW.team_id, NEW.admin_id, NEW.user_id, NEW.thread_id, NEW.reason, NEW.legal_hold,
      NEW.duration_minutes, NEW.requested_at, NEW.request_expires_at)
     IS DISTINCT FROM
     (OLD.id, OLD.team_id, OLD.admin_id, OLD.user_id, OLD.thread_id, OLD.reason, OLD.legal_hold,
      OLD.duration_minutes, OLD.requested_at, OLD.request_expires_at) THEN
    RAISE EXCEPTION 'a break-glass request cannot be changed' USING ERRCODE = '55000';
  END IF;
  IF NEW.status = OLD.status THEN
    IF (NEW.approver_id, NEW.self_approved, NEW.decided_at, NEW.decided_by, NEW.starts_at,
        NEW.expires_at, NEW.ended_at)
       IS DISTINCT FROM
       (OLD.approver_id, OLD.self_approved, OLD.decided_at, OLD.decided_by, OLD.starts_at,
        OLD.expires_at, OLD.ended_at) THEN
      RAISE EXCEPTION 'a break-glass decision cannot be changed' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'pending' AND NEW.status = 'approved' THEN
    IF now() >= OLD.request_expires_at THEN
      RAISE EXCEPTION 'the break-glass request lapsed' USING ERRCODE = '55000';
    END IF;
    -- KOBE-796: a deleted Workspace has nothing left to read.
    IF EXISTS (SELECT 1 FROM "public"."teams" t WHERE t.id = OLD.team_id AND t.state = 'deleted') THEN
      RAISE EXCEPTION 'the workspace was deleted' USING ERRCODE = '55000';
    END IF;
    PERFORM "public"."break_glass_lock_admin_set"();
    IF NEW.approver_id IS NULL OR NOT "public"."break_glass_is_site_admin"(NEW.approver_id) THEN
      RAISE EXCEPTION 'only an active site admin can approve break-glass' USING ERRCODE = '42501';
    END IF;
    IF NEW.approver_id IS NOT DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'the subject of a break-glass request cannot approve it' USING ERRCODE = '42501';
    END IF;
    IF NEW.approver_id = OLD.admin_id THEN
      -- D10: a second Admin or the Owner approves "when one exists": another ACTIVE site admin.
      -- Only a single-active-admin site self-approves, and the grant is flagged. The other
      -- admins' rows are share-locked too (belt and braces with the admin-set lock).
      PERFORM 1 FROM "public"."site_roles" r JOIN "public"."users" u ON u.id = r.user_id
        WHERE r.user_id <> OLD.admin_id AND u.deactivated_at IS NULL
        FOR SHARE OF r, u;
      IF FOUND THEN
        RAISE EXCEPTION 'a second site admin must approve this request' USING ERRCODE = '42501';
      END IF;
      NEW.self_approved := true;
    ELSE
      NEW.self_approved := false;
    END IF;
    NEW.decided_at := now();
    NEW.decided_by := NEW.approver_id;
    NEW.starts_at := now();
    NEW.expires_at := now() + make_interval(mins => OLD.duration_minutes);
    NEW.ended_at := NULL;
    RETURN NEW;
  END IF;

  IF NEW.approver_id IS DISTINCT FROM OLD.approver_id OR NEW.self_approved <> OLD.self_approved
     OR NEW.starts_at IS DISTINCT FROM OLD.starts_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'only an approval sets the approver and the window' USING ERRCODE = '55000';
  END IF;

  -- KOBE-796: the deletion job's site-level settlement revokes the open grants of a Workspace in
  -- `deleting` as the system (no person: decided_by stays NULL). Only `deleting` allows it, which
  -- only the teams guard can set (approval, grace period, hold check).
  IF OLD.status IN ('pending', 'approved') AND NEW.status = 'revoked' AND NEW.decided_by IS NULL
     AND "public"."kobe_team_deleting"(OLD.team_id) THEN
    NEW.decided_at := now();
    NEW.ended_at := now();
    RETURN NEW;
  END IF;

  IF (OLD.status = 'pending' AND NEW.status IN ('denied', 'revoked'))
     OR (OLD.status = 'approved' AND NEW.status = 'revoked') THEN
    -- Denied by a site admin other than the requester; revoked (or withdrawn) by any site
    -- admin except the subject.
    IF NEW.decided_by IS NULL OR NOT "public"."break_glass_is_site_admin"(NEW.decided_by) THEN
      RAISE EXCEPTION 'only a site admin can deny or revoke break-glass' USING ERRCODE = '42501';
    END IF;
    IF NEW.decided_by IS NOT DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'the subject of a break-glass request cannot decide it' USING ERRCODE = '42501';
    END IF;
    IF NEW.status = 'denied' AND NEW.decided_by = OLD.admin_id THEN
      RAISE EXCEPTION 'withdraw your own request instead of denying it' USING ERRCODE = '42501';
    END IF;
    NEW.decided_at := now();
    NEW.ended_at := now();
    RETURN NEW;
  END IF;

  IF NEW.status = 'expired' AND (
       (OLD.status = 'pending' AND now() >= OLD.request_expires_at)
       OR (OLD.status = 'approved' AND now() >= OLD.expires_at)) THEN
    IF OLD.status = 'pending' THEN NEW.decided_at := now(); END IF;
    NEW.decided_by := OLD.decided_by;
    NEW.ended_at := COALESCE(OLD.expires_at, now());
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'break-glass grant cannot go from % to %', OLD.status, NEW.status
    USING ERRCODE = '55000';
END;
$function$;


# KOBE-788: DW-1: Workspace state, approval rule and teams guard

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #755); earlier: in review (branch committed, not pushed)
- **Branch / worktree:** `group-157-dw-1-state` in `../Kobe-g157`
- **Depends on:** none (first ticket of the delete-workspace lane, spec `docs/specs/delete-workspace.md`)

## Plan

1. Migration commit: `teams` state and deletion columns (0265, generated), `teams_deletion_guard`
   trigger and helpers (0266, custom), guard DB tests, probe case.
2. Feature commit: §5.12 audit events, the approval-rule setting in the Site settings API (owner
   only, audited), permission `site.settings.workspace_deletion` (owner), this ledger.

## Decisions

- **Columns** (§5.1): `state` (text + check, default `active`), `deletion_requested_by/at`,
  `deletion_reason` (required at request, ≤ 2000, like legal-hold reasons), `deletion_rule`,
  `deletion_approved_by/at`, `deletion_self_approved`, `delete_after`, `deletion_confirmed_by/at`
  (the renewed confirmation after a hold, §5.6; not named in the spec's column list),
  `deletion_started_at`, `deleted_at`, `deletion_progress`, `deletion_summary`.
- **The guard stamps every time** (`requested_at`, `approved_at`, `delete_after` = approval +
  30 days, `confirmed_at`, `started_at`, `deleted_at`) and the rule; what the writer sends is
  overwritten, as in `legal_holds_guard`.
- **Actors are asserted by the writer** (ids on the row), as for legal holds and break-glass; the
  server authenticates them. Denial, withdrawal and cancel only clear fields (the safe direction):
  the database does not check who did it, like a cancelled legal-hold release. DW-3's API checks
  "any Site admin" and audits who.
- **Rule `two_admins`:** requester and approver are active site admins (the owner counts); the
  approver differs from the requester unless no other active admin exists (then flagged
  `deletion_self_approved`), using `legal_hold_other_admin_exists` under the admin-set lock.
  **`owner_only`:** requester, approver and confirmer are the active Site owner; never flagged.
  The rule is read from `site_settings.workspace_deletion_rule` at the request and kept on the row.
- **Blockers** at request and again at approval: Registry team; last non-Registry Workspace in
  state `active` (pending/deleting ones don't count; an advisory lock `kaiju.workspace_deletion`
  serialises approvals so two can't both pass); a `pending` or `active` hold on the Workspace, on a
  member in it, or Site-wide (`KH001`). `deleting` additionally needs `delete_after` passed, no
  such hold, and no hold released after `COALESCE(confirmed_at, approved_at)`; a renewed
  confirmation is refused while a hold exists. Confirmation is also accepted in `deleting` (for
  DW-6's resume after a hold, §5.6).
- **Frozen:** `id` always; everything once `deleted`; the slug outside `active` except at the
  `deleting → deleted` step (slug release, §5.14); request and approval fields after approval;
  progress/summary only in `deleting` (and at `deleted`). Renames stay allowed (app role keeps
  UPDATE). No DELETE grant on `teams` (unchanged; probe asserts it in every state).
- **Error codes:** 55000 transitions/blockers, 42501 wrong actor, KH001 legal hold, 23514 reason or
  unknown rule.
- **Tenancy:** the trigger and helpers are SECURITY INVOKER with pinned `search_path` and read only
  site-wide tables (`teams`, `site_settings`, `site_roles`, `users`, `legal_holds`,
  `site_legal_holds`); no team table, no team setting. No new team table, so no RLS change.
- **Setting:** key `workspace_deletion_rule` in `site_settings` (values checked by a trigger on
  `site_settings`). Owner-only change is enforced by the route (`site.settings.workspace_deletion`,
  owner) and again by `setWorkspaceDeletionRule()` (active owner check). `PUT /v1/site/settings
{ workspaceDeletionRule }`; a non-owner gets 403 and nothing in the request is written; each
  effective change records `governance.workspace_deletion_rule.changed {rule, previous}`.
- **Audit events** (all of §5.12 defined now, emitted by later tickets except the rule change):
  `governance.workspace_deletion.*` use scope `team` (team_id = the Workspace; the Site log shows
  every row), following break-glass; the spec's "Site-scope, with team_id set" maps to that, since
  scope `site` here means "no team". Fields: rule, selfApproved, deleteAfter, reason enum, step
  names, counts; never the reason text. DW-3/DW-6/DW-9 may extend the fields.
  New keys `deleteAfter` and `objects` are on the Site audit view allow-list (`site-view.ts`).
- **Docs (guide): none in DW-1.** Nothing a member or admin sees in the app changes: there is no
  console control for the rule and no way to request a deletion yet. The setting is reachable
  only through the API by the owner; documenting a rule for a feature that cannot be used would
  mislead. DW-4 adds the Settings control and the Site admin guide text (§5.17 list). The audit
  table (`docs/audit-log.md`) is regenerated with the new rows.

- **Grace length (coordinator decision, 2026-11-28):** unset = 30 days. The database owner or a
  superuser may shorten it for a test install with
  `ALTER DATABASE <db> SET kaiju.workspace_deletion_grace = '<interval>'`. `workspace_deletion_grace()` reads only the
  database-level row of `pg_db_role_setting` (never `current_setting()`), so a session `SET` or an
  `ALTER ROLE` default by the app role is ignored, and the app role cannot `ALTER DATABASE`
  (tests). Clamped to at least 1 minute; a non-interval value refuses request and approval
  (22023). A non-default grace raises a WARNING (server log) at request and approval; the
  effective `delete_after` is on the row and in the `.approved` event. No API, CLI or chart value
  sets it. Named `kaiju.` (new setting), so no rename allowlist entry. **DW-10:** document it in
  the runbook/test notes only.

## Open questions (for Chris or the coordinator)

- (none open from review 2026-11-28; DW-3 note: §5.12 events carry the rule only, the actors are
  on the row, and the cancel reason (§5.4) is not stored anywhere yet: review L4.)

## Review 2026-11-28 (fixed in 0266, additive commit)

- M1: the last-Workspace check locks the other active non-Registry rows `FOR SHARE` in id order:
  READ COMMITTED re-checks them, REPEATABLE READ/SERIALIZABLE fail 40001; two crossed approvals
  may deadlock (40P01), still safe. Tests: second approval under REPEATABLE READ refused; two
  concurrent RR approvals of the last two Workspaces, exactly one succeeds.
- L1: approval refused (42501) when the requester may no longer request under the stored rule.
- L2: `deleting → deleted` refused (KH001) while a hold covers the Workspace.
- L3: `WORKSPACE_DELETION_GRACE_DAYS` documented as the default only (read `delete_after`);
  `.approved`/`.resumed` doc text fixed.

## Evidence (acceptance criteria → test or command output)

- ac-1 states, order, deleted/id final: `packages/db/src/workspace-deletion.db.test.ts`
  "teams state (ac-1)".
- ac-2 rules, self-approval, rule kept on the request: same file, "approval rule (ac-2)".
- ac-3 owner-only change, audited: same file "the rule setting (ac-3)" and
  `services/server/src/routes/site-settings-workspace-deletion.db.test.ts`.
- ac-4 Registry, last Workspace, holds (team, member, Site), grace, re-confirmation: same file,
  "blockers (ac-4)".
- ac-5 probe: `packages/db/src/probe.db.test.ts` "a Workspace in deletion" (team C in
  pending_deletion, deleting, deleted: no team B row seen, changed or deleted, teams undeletable);
  full probe suite green.

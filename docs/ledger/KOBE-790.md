# KOBE-790: DW-3: Deletion request, approval and cancel API

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #760); earlier: in review (branch committed, not pushed)
- **Branch / worktree:** `group-162-dw3-request-api` in `../Kobe-g162`, stacked on
  `group-161-dw2-state-everywhere` (DW-2, KOBE-789)
- **Depends on:** DW-1 (KOBE-788, guard 0265/0266), DW-2 (KOBE-789), DW-5 (0267). Spec
  `docs/specs/delete-workspace.md` §5.2-§5.6, §5.15.

## Plan

1. Migration commit (0268): `paused_by = workspace_deletion`; notification kinds
   `team.deletion.scheduled`, `.reminder_week`, `.reminder_day`; `notifications_deletion_uniq`.
2. Feature commit: API, side effects, notices job, emails, audit enums, docs, this ledger.

## Decisions

- **API** (`routes/site-team-deletion.ts`, under `/v1/site/teams/:teamId/deletion`): `GET`
  (state, request, approval, blockers, actions), `POST` (request: reason 10-2000 + slug),
  `/approve` (slug), `/deny`, `/withdraw`, `/confirm`, `/cancel` (reason). Permissions
  `site.teams.delete` (admin; request, approve, deny, withdraw, confirm) and
  `site.teams.delete_cancel` (admin). Bodies are strict: no option exists to deactivate anyone (ac-5).
- **The guard is the rule** (`workspace-deletion/store.ts`): the server never re-checks who may
  request/approve/confirm; it maps the trigger's refusals (42501 → 403 `not_allowed`, 55000 → 409
  `refused`, KH001 → 409 `legal_hold`) and passes the trigger's message. It checks only what the
  guard leaves to the caller: the slug, state preconditions, deny (not the requester, and
  `workspace_deletion_may_act` of the stored rule: the guard's own helper, read-only) and withdraw
  (the requester). `GET` blockers use the guard's helpers too (`workspace_hold_blocks`).
- **L5 (concurrent approvals):** request and approve take the guard's advisory lock
  (`kaiju.workspace_deletion`) before locking the row, so approvals queue instead of deadlocking in
  the last-Workspace check; 40P01/40001 are retried twice, then 409 `busy`; lock timeout → `busy`.
- **Approval order (L1 of DW-2's review):** the approval commits `pending_deletion` first (plus
  `bumpModelsConfig`, so the model sync drops the gateway team and keys on commit). Then, after
  commit, in §5.4's order (`effects.ts`): cancel runs (new `cancelTeamRuns`, the scheduled-cancel
  path generalised: every queued/running/waiting run, `system_cancelled`, audit `run.cancelled
reason=workspace_deletion`; approvals expire and run tokens are revoked by that path), pause
  active schedules (`paused_by = workspace_deletion`, audit `schedule.deactivated`), hibernate
  sandboxes (`deps.teamHibernator`, set from the lifecycle in `startup/server.ts`, `force`), revoke
  remaining run tokens, revoke invitations (audit `identity.team_invitation.revoked`, system),
  expire remaining approvals, close egress requests, then **cancel runs once more**. Each step
  re-checks the state (a cancel may come first), is idempotent, and its failure is logged and
  reported in `effects.failed`.
- **Backstop:** ServerJob `workspace-deletion-notices` (15 min, leader lock
  `kaiju.workspace-deletion-notices`) repeats the stops for every `pending_deletion` Workspace (a
  failed step, a busy sandbox, a run a request started just before the commit) and writes the notices.
- **Egress requests** have no `expired` status: they close as `denied` by the approving admin
  (no requester notice). A new enum value was not worth a migration and client changes.
- **Cancel:** state back to `active` with every field cleared (guard), `bumpModelsConfig` (keys
  re-created on commit). After commit: schedules with `paused_by = workspace_deletion` resume
  with their next occurrence (audit `schedule.activated by=workspace_deletion`), then
  `syncAgentSchedules` for the Workspace (DW-2 carry-over); the deletion notices are deleted (so a
  later approval notices again; the unique index is per kind and member). An admin's own pause
  stays. Invitations and expired approvals stay as they are.
- **Reasons (DW-1 L4, review g162 L4, coordinator):** kept in the audit events, no new column:
  `.requested {requestReason}`, `.denied`/`.withdrawn {requestReason}` (the row clears it),
  `.cancelled {cancelReason, requestReason}`; both keys are on the Site audit view allow-list.
- **Confirm** writes `deletion_confirmed_by` (guard stamps the time; refused under a hold, KH001)
  and records `governance.workspace_deletion.resumed {confirmed: true}`; allowed in `deleting` too
  for DW-6's resume.
- **Notices (ac-4):** members (admins included, active accounts) get a bell notice
  (`team.deletion.*`, actor = approver, `delete_after` joined in the list API) and an email at the
  approval, 7 days and 1 day before. The notice row is the claim (`ON CONFLICT DO NOTHING
RETURNING`): only new rows are emailed. A reminder whose moment fell before the approval (short
  test grace) is skipped. A process without a mail relay writes none (as git expiry). Workspace
  admins get the admins' approval email instead of a second member email.
- **Emails:** request, approval and cancel to every active Site admin and the Workspace's active
  admins (one per address), background, best effort. Request and cancel emails carry the reason.
- **Audit:** enums extended (`run.cancelled.reason`, `schedule.deactivated.by`,
  `schedule.activated.by` + `workspace_deletion`); `docs/audit-log.md` regenerated. No new event.
- **Web:** only what the new values need to render (paused label, the three notice texts, the
  `delete_after` field); the console UI is DW-4.

## Review g162 (fixed, additive commit)

- M1: notices belong to one approval: `noticeMembers` first deletes `team.deletion.*` rows older
  than `deletion_approved_at`, so leftovers of a cancelled deletion never block the unique index.
  The 15-minute pass also finishes a half-done cancel: active Workspaces with schedules
  `paused_by = workspace_deletion` or deletion notices get `applyCancelEffects` again.
- L1: every approval step share-locks the `teams` row in its own transaction and does nothing
  unless still `pending_deletion` (`cancelTeamRuns` checks per run); cancel steps check `active`.
- L2: a cancel never resumes a schedule whose owner is deactivated or gone: it is relabelled
  `deactivation`; `pauseOwnerSchedulesInTx` and the owner sweep also take `workspace_deletion`.
- L3: closed egress requests are audited `egress.request.decided {cause: workspace_deletion}` as
  the system; the doc row says `decided_by` is the approver, who did not decide them.
- L5: at the approval, admins never get the member email, whichever writer claims the notices.
- I3 (approval email wording) and I5 (stale comment in the state-jobs test) fixed too.
- Round 2 R1: the repair loop catches and logs per Workspace (`repairCancels`, tested). I5:
  the state-jobs test now approves its pending Workspace, so the notices job runs there; its
  writes are listed in `PENDING_WRITES_ALLOWED`.
- Not tested directly: the L1 race (a cancel committing between the outer check and a step).

## Docs (guide)

Updated: `admin/site-admin.md` (new "Deleting a workspace": rule, steps, read-only effects,
notices, cancel, confirmation after a hold, accounts stay active, API until DW-4's console),
`reference/retention-and-deletion.md` ("When a workspace is deleted", member view),
`glossary.md` (Pending deletion, Workspace deletion approval), `memory.md` (dropped "no way to
delete a workspace"). Left for DW-4/DW-10 (§5.17): banner and read-only UI, team-admin banner,
For agents pages, install/backup/runbook pages, release notes.

## Open questions (for Chris or the coordinator)

- No `team.deletion.cancelled` notice for members: a cancel removes the deletion notices but
  does not tell members it was cancelled (spec asks for none). Add one in DW-4?
- `GET …/deletion` returns state, request, approval, blockers and actions, not the §5.3 counts
  (threads, files, bytes, people left with no Workspace): DW-4's dialog needs them.
- Spec's `…/resume` (job resume after a halt) is DW-6; `/confirm` covers the renewed
  confirmation in both `pending_deletion` and `deleting`.

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/workspace-deletion/workspace-deletion.db.test.ts` "permissions and
  the approval rule": permission 403, slug/reason, two admins (own approval refused by the guard,
  deny/withdraw rules), owner-only (admins refused, owner requests and approves, any admin
  cancels), Registry refused; `authz/permissions.test.ts`.
- ac-2: same file "approval": every stop with counts and rows checked, audit order after the
  approval as the system, model config bumped; "the grace period's pass" cancels a late run (L1).
- Review: "a cancel whose clean-up never ran is finished by the pass (M1, L2)", "a re-approval
  notices and mails every member again (M1, L5)", L3/L4 assertions in the approval and flow tests.
- ac-3: "cancel": state, schedules resumed (admin pause kept), notices removed, keys asked for,
  invitations stay revoked, cancel email; a hold during grace → `/confirm` 409 → release → the
  move to `deleting` refused until `/confirm`, then allowed; cancel refused once deleting.
- ac-4: "notices every member…", "reminds 7 days and 1 day before, once each" (bell + email,
  idempotent); request email to Site and Workspace admins.
- ac-5: strict bodies (`deactivateMembers` → 400), no user deactivated, memberships kept.
- L5: "concurrent approvals serialise instead of deadlocking"; last Workspace refused afterwards.

# KOBE-862: Tell members when a Workspace deletion is cancelled

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #777); earlier: in review (branch committed, not pushed)
- **Branch / worktree:** `group-179-kobe-862-cancel-notice` in `../Kobe-g179`
- **Spec:** `docs/specs/delete-workspace.md` §5.4 (now names the cancel notice), §5.15.

## Decisions

- **New kind `team.deletion_cancelled`** (migration 0270: `notifications_kind` CHECK only),
  deliberately outside `team.deletion.%`: the cancel's clean-up and the pass's half-cancel
  detection delete/look for `team.deletion.%`, the bell hides those without a `delete_after`, and
  the protocol requires `delete_after` on them. Names the canceller (`actor_user_id`), no
  `delete_after`. Web: "<admin> (site admin) cancelled the deletion of this workspace; it is
  active again.", label "Workspace deletion".
- **Exactly once, no new column or index (review L1):** the notices are written in
  `cancelDeletion`'s own transaction (now run in `withTeam` for that Workspace, via
  `changeTeam(..., inTeam)`), so the move out of `pending_deletion` is the claim: every active
  member gets one, whether or not the approval's notices were ever written. The clean-up
  (`applyCancelEffects`) only removes the `team.deletion.*` notices again. Written even without
  a mail relay (only the scheduler has none, and it never cancels). A new approval + cancel
  notices again (one per cancel).
- **Withdraw / deny** of a never-approved request: those paths never write the notice (tested).
- **Email** (`deletionCancelledNoticeMessage`, subject "The deletion of the X workspace was
  cancelled; it is active again (app)", no reason): only from the route, in the background after
  the cancel committed, to the noticed members who are not Site or Workspace admins; those get
  the admins' cancel email with the reason (as at approval). The 15-minute pass never mails a
  cancel, so no admin gets two (review L2). If the process stops between the commit and the
  email, the email is lost and the bell notice stays (as for the other deletion emails). One send
  per address; a refused address is logged and does not stop the others.
- **Canceller (review L3):** always the cancel's own actor (`by`), known in its transaction; no
  audit lookup and no fallback to the approver.

## Verification

- TDD: `services/server/src/workspace-deletion/cancel-notice.db.test.ts` failed 4/5 first, then
  passed: withdraw + deny send nothing; cancel → one notice per active member (deactivated
  skipped), member emails once, admin gets only the admins' email, bell shows it; later pass
  writes/sends nothing; cancel after the approval's notices were lost still notices everyone
  (L1, with a refused address); store-only cancel names the canceller and the pass mails nobody
  (L2, L3); second approval + cancel notices again.
- `workspace-deletion.db.test.ts`, all of `src/workspace-deletion` and `src/notifications` DB
  tests; `@kaiju/db` notification/migrate/probe DB tests; server, protocol, db unit tests; web
  `lib/notifications`; typecheck and lint (server, web, protocol, db); rename guard; site wording.

## Docs (guide)

Updated `admin/site-admin.md` (Deleting a workspace, step 4: members' notice and email quoted
exactly (review L4), admins' email instead, none for withdraw/deny) and `reference/retention-and-deletion.md` (When a workspace is deleted: the cancel
notice). `admin/team-admin.md` needs nothing (it already says only a site admin can cancel). No
"For agents" change: agents see no notifications.

## Open questions

- None.

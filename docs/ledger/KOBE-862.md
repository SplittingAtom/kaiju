# KOBE-862: Tell members when a Workspace deletion is cancelled

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (branch committed, not pushed)
- **Branch / worktree:** `group-179-kobe-862-cancel-notice` in `../Kobe-g179`
- **Spec:** `docs/specs/delete-workspace.md` §5.4 (now names the cancel notice), §5.15.

## Decisions

- **New kind `team.deletion_cancelled`** (migration 0270: `notifications_kind` CHECK only),
  deliberately outside `team.deletion.%`: the cancel's clean-up and the pass's half-cancel
  detection delete/look for `team.deletion.%`, the bell hides those without a `delete_after`, and
  the protocol requires `delete_after` on them. Names the canceller (`actor_user_id`), no
  `delete_after`. Web: "<admin> (site admin) cancelled the deletion of this workspace; it is
  active again.", label "Workspace deletion".
- **Exactly once, no new column or index:** the notices are written in the same `withTeam`
  transaction that removes the approval's `team.deletion.*` notices (`applyCancelEffects` →
  `replaceNotices`). Those notices are the claim: a repeated clean-up (the 15-minute pass's
  half-cancel repair, a retry) finds none and writes nothing. A deletion whose approval told
  nobody (no mail relay, same rule as `noticeMembers`) tells nobody of its cancel either.
  A new approval + cancel notices again (one per cancel).
- **Withdraw / deny** of a never-approved request: no notices exist, and those routes never call
  the clean-up, so nothing is sent (tested).
- **Email** (`deletionCancelledNoticeMessage`, subject "The deletion of the X workspace was
  cancelled; it is active again (app)", no reason): from the route, in the background after the
  notices committed; Site/Workspace admins are skipped there because they get the admins' cancel
  email with the reason (as at approval, review L5 of KOBE-790). When the pass finishes a cancel
  whose route stopped, nobody got the admins' email, so every noticed member is mailed. One send
  per address; a refused address is logged and does not stop the others (same as the existing
  notices; there is no email retry in this channel).
- **Canceller in the repair path:** read from the cancel's audit event
  (`governance.workspace_deletion.cancelled`, latest, user actor); falls back to the approver.
- `CancelEffects` gains `membersNoticed` (returned by `POST …/cancel` as `effects.membersNoticed`).

## Verification

- TDD: `services/server/src/workspace-deletion/cancel-notice.db.test.ts` failed 4/5 first, then
  passed: withdraw + deny send nothing; cancel → one notice per active member (deactivated
  skipped), member emails once, admin gets only the admins' email, bell shows it; later pass
  writes/sends nothing; store-only cancel repaired by the pass with a refused address; second
  approval + cancel notices again.
- `workspace-deletion.db.test.ts`, all of `src/workspace-deletion` and `src/notifications` DB
  tests; `@kaiju/db` notification/migrate/probe DB tests; server, protocol, db unit tests; web
  `lib/notifications`; typecheck and lint (server, web, protocol, db); rename guard; site wording.

## Docs (guide)

Updated `admin/site-admin.md` (Deleting a workspace, step 4: members' notice and email, none for
withdraw/deny) and `reference/retention-and-deletion.md` (When a workspace is deleted: the cancel
notice). `admin/team-admin.md` needs nothing (it already says only a site admin can cancel). No
"For agents" change: agents see no notifications.

## Open questions

- None.

# KOBE-791: DW-4: Site console and Workspace banner UI

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #761); earlier: in review (branch committed, not pushed)
- **Branch / worktree:** `group-163-dw4-console-ui` in `../Kobe-g163`, stacked on
  `group-162-dw3-request-api` (DW-3, KOBE-790) on `group-161-dw2-state-everywhere` (DW-2)
- **Depends on:** DW-3 (API), DW-2 (state gating). Spec `docs/specs/delete-workspace.md` §5.2-§5.5,
  §5.15, §5.17.

## Plan

1. Server: what the dialog needs (DW-3 open item), viewer-aware actions, state fields for the
   list, the switcher and the Team console. DB tests first.
2. Web: Site console Teams (state column, filter, dialog, panel), Settings (rule), member banner
   and read-only composer, Team console banner, 409 handling. Unit tests first.
3. Browser spec, guide pages, this ledger.

## Decisions

- **Dialog data in `GET …/deletion`** (`workspace-deletion/summary.ts`): `summary` (members,
  `leftWithoutWorkspace` by name and email, threads incl. Trash, projects, files and bytes,
  agents, skills, schedules, enabled connectors), recomputed on every read while active or
  pending (the approver sees it fresh), null once deleting. Counts are read under the Workspace's
  RLS (`withTeam`). "No other Workspace" = no membership in another **active, non-Registry**
  Workspace (one `scanTeams(WORKING)`); a Workspace itself pending deletion is not somewhere to go.
  `files`/`bytes` add attachments (`files`), live `workspace_files` and `project_files` (a close
  estimate of storage, not an object count; tree entries share blobs).
- **Grace end date:** `grace {days, seconds, endsAt}`; `endsAt` = `now() +
workspace_deletion_grace()` before approval (so a shortened test grace shows correctly), the
  stored `delete_after` after. The UI shows date and time when the grace is under a day.
- **Actions per viewer (ac-3):** `workspace_deletion_may_act(rule, viewer)` (the guard's own
  helper; stored rule once requested, else the current one) gates request, approve, deny and
  confirm; approve is hidden from the requester while another active Site admin exists (two
  admins rule; the guard would refuse with 42501); confirm only when a hold was released since the
  approval or last confirmation (`workspace_hold_released_since`, `approval.confirmationNeeded`).
  DW-3's test expected `approve: true` for the requester with a second admin present: changed to
  false (intended). Confirm in `deleting` (DW-6 resume) is no longer offered by `actions`; DW-6
  adds its own resume action.
- **Blockers in pending:** only `legal_hold` (the last-Workspace rule is about leaving `active`).
- **Lists:** `/v1/site/teams` adds `deletionRequested`, `deleteAfter`, `deletedAt`,
  `deletionStep` (`deletion_progress->>'step'`, for "Deleting (step)"); `/v1/me/teams` adds
  `deleteAfter` (by-id read with a state filter); `/v1/team` adds `state` and `deleteAfter`.
  OpenAPI catalog updated.
- **Site console › Teams:** State column (Active, Deletion requested, Pending deletion until
  _date_, Deleting (_step_), Deleted); **Show** filter Current (default, everything but deleted) /
  Deletion requested or pending / Deleted. **Delete workspace…** only on active rows without a
  request and only when the rule allows the viewer (`canAskToDeleteWorkspace`: owner under
  owner_only, owner or admin under two_admins; unknown rule shows it, the server decides). Other
  rows get **Deletion** (a panel showing status and only the server's `actions`). Deleted rows
  offer no Rename or Manage members.
- **Dialogs:** request (summary, blockers with links, kept, cannot delete with `kaiju backup` and a
  link to Backup and restore, people left with no workspace, grace and end date, reason 10-2000,
  slug), approve (request shown, summary recomputed, slug again, self-approval note), cancel
  (reason). Deny, withdraw and confirm use the confirm dialog. No checkbox or deactivation control
  anywhere (ac-2); the CLI name follows the rename (`kaiju backup`, as the docs say).
- **Settings:** Workspace deletion approval radio group; only the Site owner gets the Save button,
  others see it disabled with "Only the Site owner can change this".
- **Members (ac-4):** the chat reads `state`/`deleteAfter` from `/v1/me/teams`; a pending Workspace
  shows a non-dismissible banner ("This workspace will be deleted on _date_ … Export my data",
  the member's conversation export) and replaces the composer with a read-only note. Team admins
  see the same in the chat (they are members) and, in the Team console, a warning banner on every
  page with no actions. `apiRequest` announces any 409 `workspace_pending_deletion`
  (`kaiju:workspace-state`); the chat re-reads the active team, so an approval during a session
  turns the UI read-only instead of piling up errors. Other write controls (new thread, uploads,
  settings) are not hidden one by one: the server refuses them and its message ("…scheduled for
  deletion and is read-only…") is shown where errors already show.
- **Browser spec** (`e2e/browser/tests/workspace-deletion.spec.ts`): its own Workspace
  `e2e-deletion-probe` (see the review section for who is in it): request, approval, member2's chat banner with Export my
  data and no composer and a 409 on a write, cancel. Its
  `finally` always returns the probe to active with no request (cancel, withdraw or deny). If the
  rule needs another admin to approve, it skips after the request and withdraws.

## Review g163 (fixed, additive commit)

- M1: `actions.request`, `approve` (and `confirm`, L2) are false while any blocker stands (a hold
  placed after the request, the last Workspace); the approve dialog then shows the blockers with
  their links and no slug field or button, even if a server said otherwise.
- M2: the browser spec reads `grace.seconds` after the request and skips (withdrawing) when the
  grace is under a day; `finally` always settles the probe (cancel, withdraw or deny).
- L1: `request.requesterMayAct` (`workspace_deletion_may_act(stored rule, requester)`) gates
  approve; the panel says the request can only be denied and asked again.
- L2: confirm is not offered while another hold is still active.
- L3: the Team console re-reads its access quietly on `kaiju:workspace-state` (banner appears, the
  page keeps its state).
- L4: the probe is now created with `KAIJU_USER` as its only team admin (a team needs one, so
  member2 could never be removed); member2 joins as a plain member for the run and is removed in
  `finally` (after the probe is active again; members change only then), with their active team
  put back (earlier team, else their other non-Registry one). Cost: `KAIJU_USER` stays a team admin
  of the probe (README fixture note). The spec no longer checks the Team console banner in the
  browser (member2 is not a team admin there); unit-tested in `console-shell.test.tsx`.
- Not changed: I1 (deactivated people listed among those left without a Workspace), I3 (summary on
  every POST answer).

## Docs (guide)

`admin/site-admin.md` (Deleting a workspace rewritten as the console flow: state column, filter,
dialog contents, panel, approve/deny/withdraw/confirm/cancel, the rule under Settings; DW-3's
"API until the console" paragraph replaced by an API pointer), `admin/team-admin.md` (banner, no
actions), `getting-started.md` (member note), `reference/retention-and-deletion.md` (banner,
read-only composer), `for-agents/working-in-a-sandbox.md` (409 `workspace_pending_deletion`: tell
the user, don't retry). Glossary already had both terms (DW-3). Left for DW-10: install, backup,
runbook, release notes.

## Open questions (for Chris or the coordinator)

- The spec workspace `e2e-deletion-probe` stays on the test site between runs (it can only go by
  being deleted, which the spec must never do). DW-11 may delete it for real.
- DW-3's question stands: no member notice when a deletion is cancelled (the notices are removed).
- The browser spec was typechecked only (`npx tsc -p e2e/browser`); not run against the test site.

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/workspace-deletion/dialog.db.test.ts` (counts, people left with no
  Workspace, grace end date before and after approval, last-Workspace blocker);
  `apps/web/components/admin/site/team-deletion.test.tsx` "the Delete dialog" (counts, size,
  kept, backups, `kaiju backup` + link, people, end date, reason and slug gating, POST body;
  blockers with links).
- ac-2: same web file (no checkbox or deactivation control in request and approve dialogs);
  server bodies stay strict (DW-3 test).
- ac-3: `dialog.db.test.ts` "actions only for the people the rule allows" (two admins, owner
  only); web "Delete workspace… only for the people the rule allows", "a viewer the rule excludes
  gets none"; `site-pages.test.tsx` "Workspace deletion approval" (owner saves, admin read-only).
- ac-4: `components/chat/workspace-deletion-banner.test.tsx` (banner, date, Export my data, no
  composer, team admin, re-read after the event); `components/admin/console-shell.test.tsx` (Team
  console banner, no buttons); `lib/api/client.test.ts` (409 announces); `dialog.db.test.ts`
  "what members see" (`/v1/me/teams`, `/v1/team`).
- ac-5: `e2e/browser/tests/workspace-deletion.spec.ts` (typechecks; not run here).
- Commands: db build; server + web typecheck and lint (turbo, 13 tasks ok); web unit tests (492
  files, then the 2 fixed `lib/teams.test.ts` cases); server DB tests `src/workspace-deletion/`,
  `teams/my-teams.db.test.ts`, `authz/workspace-state.db.test.ts`; server unit tests; site wording,
  rename guard, public hygiene ok. No audit event changed (no `audit:doc`).

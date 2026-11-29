# KOBE-789: DW-2: Honour the Workspace state everywhere

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (branch committed, not pushed)
- **Branch / worktree:** `group-161-dw2-state-everywhere` in `../Kobe-g161`
- **Depends on:** DW-1 (KOBE-788, `teams.state`), DW-5 (KOBE-792). Spec `docs/specs/delete-workspace.md` §5.4, §5.9, §5.14, §12.

## Decisions

- **State sets** (`packages/db/src/team-states.ts`): `WORKING` = active (anything that writes or
  starts work), `VISIBLE` = active + pending_deletion (reads people still see, notices, re-seal),
  `LIVE` = all but deleted (security clean-ups). `scanTeams(db, caller, states, visit)` takes the
  states as a **required** argument (no default), so every caller decides and the compiler finds
  new ones; `ScannedTeam` carries `state`. Helpers `teamStateIn`, `teamStateOf(…, {lock})`
  (share-locks the row, so a DW-3 approval waits for a change that already checked `active`),
  `teamsInStates`.
- **Authz** (`authz/middleware.ts`, `authz/workspace-state.ts`): `requireTeam` (session and Kaiju MCP
  delegation paths) reads the state after the membership check (outsiders learn nothing).
  `pending_deletion`: GET/HEAD/OPTIONS pass, plus an explicit list of writes
  (`POST /v1/memory/semantic/export`: audited export of Workspace memories; `POST /v1/notifications/read`:
  the deletion notices arrive there). Everything else: `409 {code: "workspace_pending_deletion",
state, message}`. `deleting`/`deleted`: every request refused with the same code (one branch for
  clients; the message differs). The member export (`GET /v1/threads/export`) works in pending.
- **Outside `requireTeam`:** `PUT /v1/me/teams/active` opens a pending Workspace but refuses a
  deleting/deleted one; `/v1/me/teams` lists active + pending with `state`; the Site console team
  list returns `state`; Site console member add/change/remove refused (409) for non-active, roster
  readable; invitation accept refused (404, same as no invitation; in-transaction share-lock);
  SSO/SCIM `applyIdpAccess` reads memberships in VISIBLE Workspaces but changes none outside
  `active` (checked under a share lock inside each team transaction).
- **Sandbox (ac-4):** the lifecycle wake throws `SandboxWakeError("workspace_not_active")` (new
  code, mapped in run failures, compaction, branch summary, context, notebooks); the provider's
  `ensureTeam` refuses the same before its 5-minute cache (covers scheduler/eval/scan callers);
  the team reconcile skips namespaces of non-active Workspaces (counted `skipped`, never deleted).
  The provider gets `activeTeams` from `sandbox/runtime.ts` (DB); without a DB all count active.
- **Model sync (ac-5):** desired state is built from `scanTeams(WORKING)`, so a non-active
  Workspace has no Bifrost team or virtual keys after the next pass (the reconcile deletes them);
  its sealed `model_gateway_keys` rows are left for the deletion job (no write to a non-active
  Workspace); a cancel re-creates keys (the next pass upserts new vk ids).
- **Not changed:** rename of a pending Workspace in the Site console (metadata; the guard allows it,
  DW-4 decides); invitation decline (deleting one's own invitation); sandbox-wire `isLive` (DW-3's
  cancel path may still need the wire at approval). Race: a write that passed `requireTeam` just
  before an approval commits can still land; DW-3 cancels runs etc. after approval.
- **Portable/Site memory writes** go through `requireTeam` when the session has an active
  Workspace; with a pending one active they are refused until the member switches. Acceptable.

## Walkers (ac-2): every walker of all teams and its states

`scanTeams` callers: WORKING: model gateway sync, approval expiry sweep, memory vector build,
git mirror, git expiry notices, git health, git conversion sweep, `syncAgentSchedulesEverywhere`,
registry retire notices, skill late scan, `listTeamInvitationsFor`. VISIBLE (reads/counts):
`listMemberships`, `listTeamChoices` (switcher), site usage, item signals, vector coverage, pass
signals, site gauges, `isRostered`, `reachOf`, `pendingTransfer`, `listTransfers`, site summary,
site session counts, admin attention egress requests, sealed key check (a cancel must not meet
values only a dropped secret opens), `applyIdpAccess` reads (changes only active, above). LIVE:
`revokeAllInvitesSentBy` (deactivation clean-up).

Other walkers (`.from(teams)` / raw SQL): WORKING: run sweeper, retention pass, retention
shortening notices, egress blocked relay, departed skill drafts, egress request notifications,
scheduler tick, departed skill evals, learning pass sweep, budget emails, budget monitor,
sandbox-wire sweeper, Orbit eval sweep, skill hash recompute, Default sync (batch and
`teamsTotal`), skill eval runner, workspace-sync repair (all teams), offboarding sweeps
(reopen, due purges, departed, memory owners, `reopen(user)`), departed connector grants,
workspace blob GC, skill eval reaper, memory reminders, skill rescan, Site proposal relay.
VISIBLE: hibernation sweep (hibernates in pending, the safe direction; no reclaim/rebuild there),
egress header re-seal (keeps values readable for a cancel), notification email sweep (deletion
notices are mailed in the grace period), site egress request list, connector enablement list,
`liveSandboxTeams` (stopping a deactivated user's sandbox), skill usage snapshot (aggregate reads).
LIVE: `dropConnectorGrants` (a removed connector leaves no stored credential), Site break-glass
`workspacesOf` (admins of a Workspace in deletion still get the audit row). By-id lookups and joins
are not walkers. Retention and the other writers skip pending: nothing is deleted in the grace
period (§5.4); a cancel resumes them, the deletion job removes everything otherwise.

**Guards:** `startup/team-walkers.test.ts` fails on any query on `teams` (drizzle or raw SQL, in
`packages/db` and `services/server`) that neither names one Workspace nor filters on state (or
carries `team-walker-ok: <reason>`; one use: the Site console list). Mutation-checked.

## Docs (guide)

None in DW-2. Nothing a member, admin or agent sees changes yet: no Workspace can reach
`pending_deletion` before DW-3's request/approve API, so the read-only mode, the error and the
new `state` fields are unreachable. The guide pages of §5.17 (banner, read-only, export) land with
DW-4/DW-10; DW-4 should document `workspace_pending_deletion` and the switcher's `state`.

## Open questions (for Chris or the coordinator)

- DW-3: at cancel, also re-run `syncAgentSchedules` for the Workspace (a site agent removed during
  the grace period did not pause its schedules there, the walker skipped it).
- Process jobs that are not `ServerJob`s (scheduler, team reconcile, hibernation, blob GC, eval
  runner/reaper, late scan) are covered by the walker guard and unit/DB tests, not by ac-3's run.

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/authz/workspace-state.db.test.ts` (reads, refused writes, member and
  memory export, switcher, invitation, Site console; deleting/deleted refuse all; mutation-checked).
  `teams/my-teams.db.test.ts` updated for `state`.
- ac-2: list above; `startup/team-walkers.test.ts`; `packages/db/src/team-scan.db.test.ts`.
- ac-3: `startup/workspace-state-jobs.db.test.ts`: four Workspaces (one per state) seeded with every
  probe fixture and aged 400 days; every `serverJobs()` `.once()`; the active one changes in 20+
  tables, pending only in `notification_emails` (listed with reason), deleting/deleted in none.
  Removing the retention filter makes it fail. New jobs are covered automatically.
- ac-4: `sandbox/team-reconcile.test.ts` "a Workspace in deletion"; `sandbox-lifecycle.db.test.ts`
  (wake refused in pending/deleting, idle hibernation still runs in pending).
- ac-5: `models/models.db.test.ts` "drops a Workspace in deletion" (team and keys removed in
  pending and deleting, back after cancel). SSO: `sso/sso-access.db.test.ts` "a Workspace in deletion".

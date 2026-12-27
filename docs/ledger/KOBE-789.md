# KOBE-789: DW-2: Honour the Workspace state everywhere

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #759); earlier: in review (branch committed, not pushed)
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
- **Sandbox tokens (review M4):** `authenticateSandbox` (internal MCP endpoint, tools, calls,
  grants, results; git credential/transport routes) refuses any non-active Workspace
  (`not_allowed`). `/v1/sandbox/session` refuses `deleting`/`deleted` with 409
  `workspace_pending_deletion` but still mints for `pending_deletion`, so a sandbox stopping at the
  approval can finish its last workspace sync (workspace sync auth is unchanged for the same
  reason; since review R2 it refuses `deleting`/`deleted`). Sandbox-wire `isLive` unchanged (DW-3's cancel path talks to the sandbox over the wire).
- **Site console writes (review M3, L2–L4):** the gallery eval (`startGalleryEval`) and a site
  admin's egress decision (`decideEgressRequest`, share-locked in its team transaction) refuse a
  non-active Workspace with 409. Membership changes re-check under a share lock inside the
  transaction (`lockForChange` → `MembershipError "workspace_pending_deletion"`, and
  `addExistingMembers`). The owner's withdraw from another team's roster refuses a non-active
  target. Renaming a `deleted` Workspace answers 409 instead of 500; renaming one pending or being
  deleted stays allowed (metadata; DW-4 may decide otherwise).
- **Not changed:** invitation decline (deleting one's own invitation). Race (review L1): a write
  that passed `requireTeam` just before an approval commits can still land; DW-3 must set the
  state first, then cancel runs, and sweep once more (open question below).
- **Portable/Site memory writes** go through `requireTeam` when the session has an active
  Workspace; with a pending one active they are refused until the member switches. Acceptable.

## Walkers (ac-2): every walker of all teams and its states

`scanTeams` callers: WORKING: model gateway sync, memory vector build,
git mirror, git expiry notices, git health, git conversion sweep, `syncAgentSchedulesEverywhere`,
registry retire notices, skill late scan, `listTeamInvitationsFor`. VISIBLE (reads/counts):
`listMemberships`, `listTeamChoices` (switcher), site usage, item signals, vector coverage, pass
signals, site gauges, `isRostered`, `reachOf`, `pendingTransfer`, `listTransfers`, site summary,
site session counts, admin attention egress requests, sealed key check (a cancel must not meet
values only a dropped secret opens), `applyIdpAccess` reads (changes only active, above), approval
expiry sweep (review L6: expiring is the safe direction). LIVE:
`revokeAllInvitesSentBy` (deactivation clean-up).

Other walkers (`.from(teams)` / raw SQL): WORKING: retention pass, retention
shortening notices, egress blocked relay, departed skill drafts, egress request notifications,
scheduler tick, departed skill evals, learning pass sweep, budget emails, budget monitor,
sandbox-wire sweeper, Orbit eval sweep, skill hash recompute, Default sync (batch and
`teamsTotal`), skill eval runner, workspace-sync repair (all teams), offboarding sweeps
(reopen, due purges, departed, memory owners, `reopen(user)`), workspace blob GC, skill eval
reaper, memory reminders, skill rescan, Site proposal relay, `kaiju thread-file-links-backfill`
(review M2: it re-filled a Workspace being emptied).
VISIBLE: hibernation sweep (hibernates in pending, the safe direction; no reclaim/rebuild there),
egress header re-seal (keeps values readable for a cancel), notification email sweep (deletion
notices are mailed in the grace period), site egress request list, connector enablement list,
`liveSandboxTeams` (stopping a deactivated user's sandbox), skill usage snapshot (aggregate reads),
run sweeper for unanswered stops only (review L6/R1: lost starts, stale compactions and stalled
queues would re-dispatch or promote queued work, so those stay active-only), departed connector
grants (review L5: a departed member's credential goes at once, as `dropConnectorGrants`).
LIVE: `dropConnectorGrants` (a removed connector leaves no stored credential), Site break-glass
`workspacesOf` (admins of a Workspace in deletion still get the audit row). By-id lookups and joins
are not walkers. Retention and the other writers skip pending: nothing is deleted in the grace
period (§5.4); a cancel resumes them, the deletion job removes everything otherwise.

**Guards:** `startup/team-walkers.test.ts` fails on any query on `teams` (drizzle or raw SQL, in
`packages/db`, `services/server` and `packages/cli`) that neither names one Workspace nor filters
on its state, or carries `team-walker-ok: <reason>`. Since review M1 it reads only the query
(the drizzle call chain from the match, or the template literal around it), matches
`public.teams`, counts only `teams.state`/`<alias>.state` (bare `state` only when teams is the
only table), and requires a join to bind one team to a variable. Reasons given: the session's
active team (middleware), the Site console list, Site proposal displays, SSO mapping list,
Registry team name, the CLI's restricted-project report. Mutation-checked.

## Docs (guide)

None in DW-2. Nothing a member, admin or agent sees changes yet: no Workspace can reach
`pending_deletion` before DW-3's request/approve API, so the read-only mode, the error and the
new `state` fields are unreachable. The guide pages of §5.17 (banner, read-only, export) land with
DW-4/DW-10; DW-4 should document `workspace_pending_deletion` and the switcher's `state`.

## Open questions (for Chris or the coordinator)

- DW-3: at cancel, also re-run `syncAgentSchedules` for the Workspace (a site agent removed during
  the grace period did not pause its schedules there, the walker skipped it).
- DW-3 (review L1): approval must set the state first, then cancel runs and expire approvals, and
  sweep once more for runs started in the window before the commit.
- Review I1/I3 for DW-10/DW-4: rotation of the virtual-key secret during a grace period logs
  "unknown key" for the pending Workspace's stored keys (harmless; a cancel re-creates them);
  DW-4 documents `state`, `workspace_pending_deletion` and the `workspace_not_active` run text.
- Not in ac-3's run: the Orbit eval runner/reaper, skill late scan and mirror (they need a sandbox
  runtime or registry setup); covered by the walker guard and their WORKING filters.

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/authz/workspace-state.db.test.ts` (reads, refused writes, member and
  memory export, switcher, invitation, Site console; deleting/deleted refuse all; mutation-checked).
  `teams/my-teams.db.test.ts` updated for `state`.
- ac-2: list above; `startup/team-walkers.test.ts`; `packages/db/src/team-scan.db.test.ts`.
- ac-3: `startup/workspace-state-jobs.db.test.ts`: four Workspaces (one per state) seeded with every
  probe fixture, aged 400 days, plus objects under each id; every `serverJobs()` `.once()` plus the
  run orchestrator sweep (review R1), scheduler tick, team reconcile (fake kube, DB `activeTeams`), hibernation sweep and blob GC.
  Snapshot after each job: deleting/deleted unchanged; pending changes only in tables listed per
  job with a reason; no object key under a non-active id changes; the fake Bifrost has no team or
  key of one; the scheduler submits nothing for one; reconcile converges 1, skips 3; any
  error-level log fails unless it is about the active Workspace and listed (two probe-data
  errors). Mutation-checked (retention filter, scheduler filter, run sweeper acting on pending). New jobs are covered automatically.
- Review fixes: `thread-file-links.db.test.ts` (backfill skips pending/deleting),
  `mcp.calls.db.test.ts` (sandbox token refused, mutation-checked), `routes/sandbox.test.ts`
  (session), `workspace-state.db.test.ts` (site egress decision, gallery eval, in-transaction
  membership checks), `workspace-sync.db.test.ts` (sync refused for deleting/deleted, review R2).
- ac-4: `sandbox/team-reconcile.test.ts` "a Workspace in deletion"; `sandbox-lifecycle.db.test.ts`
  (wake refused in pending/deleting, idle hibernation still runs in pending).
- ac-5: `models/models.db.test.ts` "drops a Workspace in deletion" (team and keys removed in
  pending and deleting, back after cancel). SSO: `sso/sso-access.db.test.ts` "a Workspace in deletion".

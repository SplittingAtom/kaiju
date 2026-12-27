# KOBE-796: DW-9: Site-level settlement, verification and tombstone

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #765); earlier: in review (branch committed, not pushed)
- **Branch / worktree:** `group-167-dw9-settlement` in `../Kobe-g167`, stacked on
  `group-166-dw8-k8s-teardown` (DW-8 KOBE-795 merged with DW-7 KOBE-794, on DW-6 KOBE-793, DW-3,
  DW-2)
- **Spec:** `docs/specs/delete-workspace.md` §5.7 steps 14-15, §5.10, §5.11, §5.12, §5.14, §6,
  D3, D17; carry-overs review g164 L5, review g165 L3.

## Decisions

- **Snapshot first (§5.14).** The tombstone totals come from a snapshot the freeze check takes in
  its own batch transaction before any row goes (`snapshot.ts`, `progress.snapshot`): counts of
  members, threads, projects, files, agents, skills, schedules, connectors; bytes as the storage
  quota counts them (`storageUsed`); spend and tokens by month from `model_spend_daily` (complete,
  unlike `run_usage`); first and last activity (threads, projects, spend days). Kept through a
  restart; DW-6's per-step `rows` and DW-7's object counts are added at the end. A deletion
  started by a build without the snapshot still gets a summary (counts/bytes null, spend empty).
- **Settlement (`settlement.ts`, the `settlement` hook)**, phases recorded in
  `progress.settlement`, each batch under `lockDeletingTeam` (hold lock, row lock, hold check):
  1. Site memory proposals still open (`awaiting_team`, `awaiting_site`, `changes_requested`) →
     `withdrawn`, audited `memory.site_proposal.withdrawn {by: workspace_deletion}` (enum and
     `fromState` widened; `audit:doc` run). Decided ones counted as kept; rows never removed.
  2. Registry: pending submissions (`submitted`, `in_review`, `changes_requested`) of the
     Workspace's **team** skills → `retracted` (the only pre-decision withdrawal state; `withdrawn`
     needs an approval by the CHECK), claim cleared, open re-runs cancelled, in `inRegistryTx` as
     a reviewer's decision. Audit `registry.retracted {reason: workspace_deletion}` (new optional
     field). `registry_review_events.actor_id` is NOT NULL, so the history names the deletion's
     approver, with a note saying Kaiju withdrew it. Personal-scope submissions are the person's,
     not the Workspace's, and stay. Approved versions stay; `reviewDetail` shows the source team
     as "deleted workspace <name>".
  3. Access, one site-wide transaction (the break-glass outbox reads team admins in its own team
     context, so not inside `withTeam`): open break-glass grants (pending in time, approved in
     window) revoked through the guard's existing rule (H1): in the name of the deletion's approver,
     or of another active site admin when the approver is the grant's subject (`pickRevoker`,
     lowest id); none eligible (only admin is the subject): left to lapse within 24 h, counted
     `grantsLeftToLapse`, logged, and not counted by the verification. Audited
     `governance.break_glass.revoked {reason: workspace_deletion}` as the system (new optional
     field, `audit:doc` run); notifications as usual, the email says "It ended because the
     workspace was deleted." only when the revoked audit event carries `reason: workspace_deletion` (`GrantDetail.endReason`, review R2-L1; a site admin's own revocation during `deleting` keeps the usual line, tested); SSO access
     mappings deleted, audited `identity.sso.mapping.deleted`; session pointers cleared (not
     repointed: memberships of other teams are behind RLS; a cleared pointer already makes the
     app pick another membership); `notifyEgressChanged(team)` (the mcp-proxy has no LISTEN).
     Then `step_completed {step: settlement}`.
- **Migration 0269 (custom, break-glass guard)**, after review g167 H1: only narrows (a
  `deleted` Workspace takes no new request and approves none). No system revocation and no use of
  `kobe_team_deleting` (the KOBE-792 exception is DELETE-only and user-approved; the pinned
  `team-deleting-guards` test is unchanged).
- **Verification (`verify.ts`, the `verify` hook).** Order: `objects` (list the three folders;
  accept odd-shaped keys and keys a blob column still references, re-checked with DW-7's
  `referenced()`; more than 1000 keys fails; g165 L3), `namespace` (labelled for this team),
  `gateway` (Bifrost team `kobe-team-<id>` or a `kobe-vk-<id>-` key; skipped without models
  config), then in one team transaction under the deletion lock: every `TEAM_TABLES` entry and
  six site checks (`site:sso_access_mappings`, `site:session_active_teams`,
  `site:user_last_teams`, `site:break_glass_grants` open, `site:site_memory_proposals` open,
  `site:registry_versions` pending team submissions), one round trip.
- **Failure:** `progress.verification {failed, attempts, at}` and the job's `lastError`
  ("nothing-left check failed: <check>"), both in `GET …/deletion`; the job goes back to the
  owning step (`table:<root of the table>`, `step:object-storage` with `objects` reset,
  `step:kubernetes` with `kubernetes` reset, `step:settlement` with `settlement` reset; gateway:
  none, a models-config bump nudges the sync) for the first 3 failures in a row; after that it
  stays at verify so the 10-failure halt can trigger (rewound steps reset `failures`).
- **Tombstone:** same transaction as the last checks: audit `step_completed {step: verify}` and
  `governance.workspace.deleted {rows, objects}`, then `UPDATE teams SET state = 'deleted'`
  (guard stamps `deleted_at`), `slug = deleted-<20 hex>`, `settings = '{}'`, `deletion_summary`,
  final progress. New slugs starting `deleted-` are refused (`newTeamSlugSchema`, create route
  and Kaiju MCP tool) so nobody can block a tombstone's slug.
- **GET `…/deletion`:** `progress.settlement`, `progress.verification`, and `tombstone
{deletedAt, summary}` for a deleted Workspace (OpenAPI catalog updated).
- `SITE_REFERENCE_PLAN`: break-glass, pointers and mappings now name step `settlement`.
- Not done: a Site console "Deleted" filter (DW-4's UI); the list API already returns `state`.

## Review g167 (fixed, additive commit)

- H1: see the Access and Migration 0269 bullets above.
- L1: a rewind folds the cleared `objects` / `settlement` counts into `progress.carried`;
  `buildSummary` adds them (`tombstone.test.ts` "carries a rewound step's counts").
- L2: verification counts odd-shaped and referenced keys and fails `objects` when they exceed
  DW-7's `objects.kept`, or an odd key is not in `keptKeys` (unless that sample is full at 20)
  (`keepsMatch`, unit tests).
- L3: `costUsd` may be negative; a stored snapshot that no longer parses sets
  `snapshotUnreadable` (kept, in the summary, logged at the tombstone) instead of vanishing.

## Docs

`admin/site-admin.md` (settlement, verification and what a failed check shows, the tombstone,
slug release, reserved `deleted-` slugs, deleted Workspaces in the list), `memory.md` (proposals
paragraph rewritten for what deletion now does), `reference/retention-and-deletion.md` (member
view: the record that stays, slug reuse, catalog skills and proposals), `docs/audit-log.md`
(regenerated). No For-agents change (nothing an agent sees changes).

## Evidence (acceptance criteria → test or command output)

- ac-1, ac-3, ac-4: `services/server/src/workspace-deletion/settlement-verify.db.test.ts`
  "settles proposals, submissions, break-glass, mappings and pointers, then writes the
  tombstone": a Workspace with a row in every team table plus site rows goes to `deleted`;
  open proposals withdrawn, decided kept; pending team submissions retracted (history + audit),
  approved and personal kept, reviewer sees "deleted workspace Going finance"; grants revoked by
  the system; mappings and pointers gone; the live Workspace's site rows unchanged; summary
  (counts, rows, objects kept 2, bytes, spend by month equal to `model_spend_daily` before,
  activity, settlement counts); settings `{}`; slug `deleted-…`; the old slug taken by a new
  Workspace (201) and a `deleted-…` slug refused (400); `tombstone` in GET; no break-glass
  request on the tombstone.
- ac-2: same file, "leaves a failing check named in deleting …": `namespace` (rewinds to the
  Kubernetes step), then a leftover `team_retention` row (rewinds to `table:team_retention`),
  then the gateway (stays at verify); each named in progress and GET; then deleted. Mutation:
  with the table checks disabled the test fails. Kept keys accepted: ac-1 test (a referenced key
  and a folder marker stay, Workspace still deleted).
- ac-5: same file, "leaves a valid audit chain holding every event of §5.12": rule changed,
  requested/denied, requested/withdrawn, requested/approved/cancelled, approved again, started,
  halted on a hold, resumed after release + confirm, steps, deleted; `verifyAuditChain` ok.
- Unit: `tombstone.test.ts` (slug, reserved prefix, rewind targets, attempts cap, summary,
  progress view). DB guard: `packages/db/src/break-glass.db.test.ts` "and Workspace deletion
  (KOBE-796)" (3 cases, incl. another team's grant not reachable).

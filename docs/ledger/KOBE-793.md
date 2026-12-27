# KOBE-793: DW-6: workspace-deletion ServerJob and table steps

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #762); earlier: in review (branch committed, not pushed)
- **Branch / worktree:** `group-164-dw6-deletion-job` in `../Kobe-g164`, stacked on
  `group-162-dw3-request-api` (DW-3, KOBE-790) and DW-2 (KOBE-789)
- **Depends on:** DW-1 (KOBE-788), DW-5 (KOBE-792: plan registry, 0267), DW-3. Spec
  `docs/specs/delete-workspace.md` §5.7, §5.16, D7, D21.

## Plan

1. Pure progress model (`workspace-deletion/progress.ts`) with unit tests.
2. Table batches (`table-steps.ts`) and the job (`deletion-job.ts`), wired in `startup/jobs.ts`.
3. DB tests, the DW-2 jobs test, metrics, the `GET …/deletion` progress field, guide pages.

## Decisions

- **No migration.** Progress lives in `teams.deletion_progress` (DW-1 column), which the guard
  lets change only while `deleting`. Nothing goes to `site_settings`, so no `JOB_SETTING_KEYS`
  entry; a fresh site writes nothing (no teams to act on).
- **Units, not indexes.** The job runs units in order: `freeze`, one `table:<name>` per entry of
  `deletionSequence()` outside the object-storage step, then `step:object-storage`,
  `step:kubernetes`, `step:settlement`, `step:verify`. The progress stores the unit's key; an
  unknown key (plan changed by an upgrade) starts over at `freeze`, which is safe because every
  batch is idempotent.
- **Batch transaction** (`batch()`): `withTeam`, `lock_timeout` 5 s, `JOB_STATEMENT_TIMEOUT`,
  `lockLegalHolds` first, then the `teams` row `FOR UPDATE` (so two leaders that overlap after a
  lost lock serialise and the cursor stays exact), state and hold check, at most 5,000 rows, the
  step's `step_completed` audit row when its last table finishes, then the new progress, all in
  one transaction. No new team-setting exception: the `teams` row is site-wide.
- **Start** (`startDue`): pending Workspaces past `delete_after` with no requested/active hold and
  no hold released since the last confirmation (the guard's own helpers) are moved by an ordinary
  `UPDATE … SET state = 'deleting'`, so the guard checks all of it again; audited `.started`.
- **Holds:** a batch halts on `workspace_hold_blocks` (requested or active; Workspace, member,
  Site-wide), not only on an approved hold. This matches what the guard refuses at the start and
  what `/confirm` refuses, so the resume rule is consistent. A KH001 from a delete guard also halts.
- **Resume:** a halt (`legal_hold` or `failed`) ends when `deletion_confirmed_at` is later than
  `haltedAt` (and, for a hold, no hold covers it). DW-3's `/confirm` (allowed in `deleting`) is the
  spec's Resume and already writes `.resumed {confirmed: true}`; no new route. `haltedAt` uses the
  database clock, because the guard stamps the confirmation with `now()`.
- **Failures:** backoff 1 min doubling to 1 h; the 10th failure in a row halts (`.halted
{reason: failure}`). Lock timeouts and deadlocks are "busy" (next tick), not failures. The
  stored error keeps the SQLSTATE and the Postgres message only (never `detail` or Drizzle's
  wrapper, which quotes parameters); other errors keep only their class.
- **Threads:** `purgeBatchInTx` with a new selection `{ kind: "team" }` (every thread, Trash
  included). Pending runs are cancelled first (`cancelTeamRuns` now also acts in `deleting`); a
  thread still left is a failure (retried).
- **Custom batches:** files and artifacts queue their thread-tree keys in
  `retention_blob_deletions` (as the purge does); projects queue tree-entry and file keys with
  `queueProjectBlobs` (owner `created_by`); semantic memory items go leaf-first along
  `superseded_by` (a cycle is a failure); an agent goes with its versions in one statement.
- **Freeze check:** cancel runs, hibernate sandboxes (`teamHibernator`, force). Claims and volumes
  go with the namespace (DW-8); the spec's per-member `offboarding/destroy.ts` call is not used
  (it would keep the volume 30 days and audit an offboarding).
- **Site-wide rows** (`SITE_REFERENCE_PLAN` step `memberships`: SSO mappings, session pointers,
  break-glass revocation) are left to DW-9's settlement step, which the DW-9 ticket lists.
- **Hooks for later tickets:** `laterSteps` in `DeletionJobDeps` (`object-storage` DW-7,
  `kubernetes` DW-8, `settlement` and `verify` DW-9). Without one the Workspace waits at that step
  (`progress.waiting`), logged once. DW-7 note: project keys are queued with the usual grace.
- **Paused:** `KAIJU_RETENTION_PAUSED` (`config.retentionPaused`): no start, no batch.
- **Metrics** (catalog + `docs/metrics.md`): `kaiju_workspace_deletion_rows_total{phase}`,
  `kaiju_workspace_deletion_batch_duration_seconds{phase}`, `kaiju_workspace_deletion_halted
{reason}`. `phase` (already allowlisted) carries the step; no new label name.
  `…_objects_total` is DW-7's. One `workspace deletion batch` log line per batch: team id, step,
  table, rows, objects, ms.
- **Team walkers:** three raw `teams` reads carry `team-walker-ok` (due pick, deleting list,
  halted gauge); each filters on `state`.
- **DW-2 jobs test:** `workspace-deletion` is the only job allowed to write the deleting
  Workspace (`DELETING_WRITES_ALLOWED`), and the test now checks it emptied it.

## Docs (guide)

`admin/site-admin.md` (after the 30 days: order, progress in `GET`, halts on a hold, retries and
the 10-failure halt, confirm to go on, paused deletions, later steps still to come) and
`reference/retention-and-deletion.md` (member view). `docs/metrics.md` rows. No new audit event
or field, so no `audit:doc` run.

## Review g164 (fixed, additive commit)

- M1: a stored unit missing from the plan (upgrade renamed/removed a table) is reset to `freeze`
  once, recorded as a failure (`lastError.step = plan`, counts toward the halt); `batch()` compares
  plan positions; `runWorkspace` stops if a unit "advanced" without moving the progress. A missing
  relation (42P01) is an ordinary failure. Test "starts over at the freeze check …".
- M2: the live fixture's in-flight run (what the harness run sweeper recovers in every team) is
  ended before `liveBefore`; nothing excluded from the comparison. The file passed 4/4 runs together
  with `workspace-state-jobs.db.test.ts`.
- M3: a new halt (hold or failure) emails Site admins once via `mailDeletionAdmins` (kind
  `halted`, `deletionHaltedMessage`); tested in both halt tests (one mail after further ticks).
- L1: outer deletes bind `team_id`; `done` needs fewer rows picked than the limit and every picked
  row deleted. L2: lock conflicts and busy batches write no progress (never reset `failures`);
  `busySince` starts a clock and an hour of busy counts as one failure. Test "treats rows held …".
- L4: `docs/metrics.md` says to read the halted gauge with `max()`. Info: guide mentions requested
  holds and halt emails; `kaiju_job_runs_total` lists the job; the plan's `superseded_by` note says
  leaf-first.
- Skipped, with reason: L3 (keys of `memory_doc_versions` and files outside a thread are not
  queued: `retention_blob_deletions` needs a thread or project id, and DW-7's prefix sweep lists both
  team prefixes; put it in DW-7's brief). L5 (break-glass revocation stays in DW-9's settlement,
  which its ticket lists; confirm in DW-9's brief). Info: an index on `superseded_by` needs a
  migration (follow-up if large teams hit the statement timeout); later-step handlers must be
  idempotent and take `lockLegalHolds` themselves (DW-7..9 briefs); the error-message SQLSTATE
  allowlist is not done (Site admins only).

- Round 2 L6: `recordFailure`/`recordBusy` change nothing once the row (read under `FOR UPDATE`)
  is halted, so an overlapping leader neither audits nor emails the halt twice; tested in the
  10-failure test (fails with the guard removed).

## Open questions (for Chris or the coordinator)

- Halting on a requested (not yet approved) hold is stricter than "a hold approved mid-deletion"
  (review accepted it; the guide says so).

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/workspace-deletion/deletion-job.db.test.ts` "moves a due Workspace
  …": due → `deleting` via the guard, not-yet-due and held stay pending; every team table empty
  (queued keys excepted), batches of at most 2 rows (`batchRows: 2`), steps audited in order.
- ac-2: "resumes from deletion_progress after a stop and a leader killed mid-step": a stop between
  batches, then a batch that dies after its deletes and before commit (rolled back, progress
  unchanged), then a new leader finishes with no error, failures reset, nothing left.
- ac-3: "halts on a hold approved mid-deletion …" (halted, rows unchanged, still halted after the
  release, resumes after `/confirm`, visible in `GET`); "halts after 10 failures …".
- ac-4: "does nothing while KAIJU_RETENTION_PAUSED is set"; metrics and log line shape in the
  ac-1 test (no names: the Workspace name and slug never appear in the log lines).
- ac-5: the live Workspace's per-table counts are equal before and after the whole file
  (`afterAll`) and after the first pass; `startup/workspace-state-jobs.db.test.ts` (DW-2 ac-3).
- Unit: `workspace-deletion/progress.test.ts` (units, backoff, halts, resume, error summary,
  unknown unit, busy clock).

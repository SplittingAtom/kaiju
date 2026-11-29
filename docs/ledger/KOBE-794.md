# KOBE-794: DW-7: object storage drain and prefix sweep

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (branch committed, not pushed)
- **Branch / worktree:** `group-165-dw7-object-storage` in `../Kobe-g165`, stacked on
  `group-164-dw6-deletion-job` (DW-6, KOBE-793) and `group-162-dw3-request-api` (DW-3)
- **Spec:** `docs/specs/delete-workspace.md` §5.7 step 12, §5.8, §5.16; review g164 L3.

## Decisions

- **The DW-6 hook.** `objectStorageStep()` (`workspace-deletion/object-storage.ts`) is the
  `object-storage` entry of `laterSteps`, wired in `startup/jobs.ts`; after it the Workspace waits
  at `kubernetes` (DW-8). The hook now gets the job's `stop()` (budget, shutdown). DW-6's batch
  start is now `lockDeletingTeam()` (timeouts, legal-hold lock, `teams` row FOR UPDATE, state
  and hold check; `HoldFound` halts the Workspace as before) and is exported with
  `writeProgress()`, so every object batch writes its progress in the same transaction as its work.
- **Phases** (`deletion_progress.objects`, optional in the schema so older rows still parse):
  `drain` (the retention pass's own `deleteBlobBatchInTx`, 100 keys, its reference and tree
  checks), `sweep`, `finish` (deletes the queue's leftovers: keys not due yet, swept already;
  writes `step_completed {step: object_storage, rows, objects}`), `done`.
- **Sweep.** Lists `<prefix>teams/<id>/` then `<prefix>skills/teams/<id>/` (`KAIJU_S3_PREFIX`
  from `BlobStore.prefix`; the team id must be a UUID; trailing slash, so `<id>x/`, `<id>-old/`
  and the bare folder name never match), 100 keys per page, listed outside the transaction and
  filtered again (`inRoot`: below the root, no empty or dot segments). In the transaction: the
  legal-hold lock (shared) and the row lock, a check that no `thread: true` blob table still has a
  team row (else a `StepError`: retried, halts after 10), then every `BLOB_REF_COLUMNS` column is
  checked (site-wide ones without a team filter, the team's own with it); a referenced key is left.
  `deleteBounded` deletes the rest. Passes repeat from the start while a pass deleted anything;
  a complete pass that deleted nothing ends the sweep, so the final listing holds only kept keys.
- **Review L3** is covered by the sweep: `memory_doc_versions` (`teams/<id>/memory/…`) and files
  outside a thread (`teams/<id>/users/<u>/uploads/…`) lie in the team prefix; the DB test puts
  both there and checks they are gone. No extra queueing.
- **Reported:** `objects.kept` (exact count, last pass) and `objects.keptKeys` (first 20; keys are
  ids and hashes, never names), in `GET …/deletion` as `objects {deleted, kept, keptKeys}`;
  a warning with the count only; `kaiju_workspace_deletion_objects_total{outcome=kept}`.
- **Counts** are of committed batches: a batch killed after its delete and before its commit
  removed objects that no count includes (the cursor is unchanged and the next page follows).
- **No object store configured** (`deps.blobs` undefined): nothing can have been stored by this
  site, so the step clears the queue rows, audits 0 objects and goes on, with a warning.
- **Metric:** `kaiju_workspace_deletion_objects_total{outcome}` (`deleted` | `kept`; `outcome`
  already allowlisted); batch duration with `phase="object-storage"`; one `workspace deletion
batch` line per batch (team id, step, rows = queue rows, objects, ms).

## Spec gap closed: draft test bundles (coordinator, 2026-11-29)

- Draft test bundles live at `<prefix>skills/drafts/<team id>/<draft id>/…`
  (`skills/drafts/test-bundle.ts`), a folder spec §2.3 does not list, and no row holds their keys.
  Decision relayed by the coordinator: a deleted Workspace keeps nothing, so they go.
- The `skill_drafts` table step (`draftsBatch`, `table-steps.ts`, like `filesBatch`) queues each
  draft's folder in `retention_blob_deletions` with the batch (key `skills/drafts/<team>/<draft>/`
  relative to the site's prefix, `thread_id` = the draft, `owner_user_id` = its author).
- The object storage step's first phase, `drafts` (before the drain, which would drop such rows),
  takes one queued folder at a time, checks the key is exactly that draft's folder (UUIDs,
  trailing slash), lists 100 bundles, deletes them with `deleteBounded` under the legal-hold lock
  and row lock, and deletes the queue row with the last page, all in one transaction (resumable:
  the queue row is the cursor). Count in `objects.drafts`. No reference check: no blob column
  holds a bundle key.
- Limit: a bundle folder whose draft row was already gone before the deletion (a send that raced
  a delete) is not queued; the retention job's `sweepOrphanDraftBundles` removes those while the
  Workspace is active. DW-9 verification may want to list `skills/drafts/<id>/`.
- Test: the DB test's Workspace has 120 bundles of its draft (two pages); all are gone after the
  job, while the live Workspace's draft bundles and a lookalike `skills/drafts/<id>x/` folder survive.

## Docs

Guide: `admin/site-admin.md` (the stored-files step: the two folders, batches, shared bucket safe,
kept files reported, `objects` in the GET, versioned buckets; "later steps" now Kubernetes and
the final record only) and `reference/retention-and-deletion.md` (member view: file contents go
last). `docs/metrics.md`: the new counter, `object-storage` phase. No new audit event or field
(`step_completed` already has `objects?`).

## Tests

Unit tests were written before the code (`object-storage.test.ts`: roots, `inRoot`, sweep
progress; first run after the code). DB: `object-storage.db.test.ts` (4: ac-1/3/5 shared bucket
with keys outside the prefix and lookalike team ids, ac-2 personal skill key kept and reported,
ac-4 stop + killed leader + resume, hold between batches halts); a mutation run (site columns
skipped, no trailing slash) failed all four. `startup/workspace-state-jobs.db.test.ts`: the
deleting Workspace's two prefixes are now emptied, every other key naming it stays, and
`retention_blob_deletions` is empty too.

Runs (2026-11-29): server unit 359 files / 4796 tests green; DB `src/workspace-deletion/` +
`src/startup/` + `retention/orphans` 8 files / 61 tests green; telemetry 89 green; `tsc`, eslint, prettier clean;
rename guard ok.

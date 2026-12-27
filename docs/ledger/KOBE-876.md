# KOBE-876: HTML iteration P3a: workspace_file_versions table (migration, RLS, probes) (HI4, HI5)

- **Status:** merged (PR #797)
- **Branch / worktree:** `kobe-876-file-versions-migration` in `../Kaiju-wt876`
- **Depends on:** none. KOBE-877 (versions and History) writes and reads the rows.

## Plan

Migration-only change (spec `docs/specs/html-iteration.md` HI4, HI5, decisions §6): the team table,
its guards, and every job that deletes content made aware of it. No writers, no routes, no UI.

## Decisions

- **Two migrations** as for every team table with SQL-only parts: `0272_workspace_file_versions`
  (generated) and `0273_workspace_file_versions_rls` (custom: canonical `team_isolation` policy,
  ENABLE + FORCE RLS, run key, legal-hold DELETE/TRUNCATE guard, immutability trigger).
- **Columns** as the spec lists, plus `id` (uuid, PK `(team_id, id)`: KOBE-877's Restore/Compare
  name a version by id) and `blob_key` (the object key the manifest row named, as
  `workspace_file_hold_history` keeps it). Server-written files can point at project objects, so
  the key is what keeps those alive; registered in `BLOB_REF_COLUMNS` (backups check it).
- `version` unique per `(team_id, user_id, path)`; checks: path rules of `workspace_files`, sha256,
  origin enum, only `proposal_commit` carries `run_id`/`tool_call_id`/`summary` (summary ≤ 500,
  `FILE_EDIT_SUMMARY_MAX`). No DB cap on size: the 1 MB text limit is the writer's (KOBE-877).
- **Run key** `(team_id, run_id) → runs ON DELETE SET NULL (run_id)`; Postgres refuses a SET NULL
  column outside the key, so the update trigger clears `tool_call_id` with it. The version stays
  when its thread is purged. Immutable otherwise (`55000`); clearing `run_id` is allowed only from
  inside the FK action (`pg_trigger_depth() >= 2`), a direct UPDATE is refused (review LOW).
- **blob_key in the team's key space** (review MEDIUM): CHECK in 0273: the key's first `teams/`
  segment is `teams/<team_id>/` (any `s3.prefix` before it) and the key has no `..`.
- **Freeing objects after a version goes** (review MEDIUM): the blob deleter drops a project
  object's queue entry while a version names it; deleting a version (retention sweep, offboarding)
  re-queues every project-tree key it named (`requeueVersionObjects`, after the 1 h project grace),
  and the deleter frees it if nothing else names it. Workspace content keys need nothing (workspace
  collection, grace restarted). Workspace deletion: its object-storage step sweeps the whole team
  prefix, so no re-queue there.
- **For KOBE-877 (writer):** insert a version inside the workspace lock (`lockWorkspace`) and refuse
  (or retry after) a `workspace_blobs` row marked `deleting`: collection marks candidates under that
  lock (gc.ts), so a version written outside it can name a blob whose object is being deleted.
- **Collector** (`workspace-sync/gc.ts`): a blob a version of the same (team, member) names is
  never marked. **Retention blob queue** (`retention/blobs.ts`): a project object a version names
  is kept. **Offboarding** deletes the member's versions with the manifest (hold-guarded).
- **Retention sweep** `retention/file-versions.ts`, step `file_versions` of the nightly pass: per
  file, delete versions ranked beyond `keep_versions` AND older than `keep_days` (whichever keeps
  more), never a held member's (`legal_hold_covers`, hold lock first, guard trigger as backstop),
  bounded batches, audited `retention.file_versions_purged` (count). The batch sets the freed
  content's `workspace_blobs.released_at = now()` so the collection grace restarts.
- **Site settings** `workspace_file_versions.keep_versions` (default 50, 1–1000) and
  `workspace_file_versions.keep_days` (default 30, 1–3650), `packages/db/src/file-versions/retention.ts`;
  a malformed or out-of-range row reads as the default.
- **Workspace deletion plan:** `workspace_file_versions` batch in step `scratchspace` after the hold
  history, before `workspace_blobs` (later orders renumbered).

## Docs

No guide change in this PR: nothing a member, admin or agent sees changes yet (no writer, no
History, no console field for the two Site settings). KOBE-877 adds History and documents version
retention (defaults 50 versions or 30 days, legal hold) in `files/file-editor.md` and
`reference/retention-and-deletion.md`. `docs/audit-log.md` regenerated for the new event.

## Open questions (for Chris or the coordinator)

- The two Site settings have no console field or API yet (only `site_settings` rows); add one with
  KOBE-877 or later?

## Evidence (acceptance criteria → test or command output)

- ac-1: `packages/db/src/workspace-file-versions.db.test.ts` (checks, run key, immutability, hold
  guard); probe fixture `workspace_file_versions` in `probe-fixtures/sandbox.ts`, probe suite green.
- ac-2: `services/server/src/retention/file-versions.db.test.ts` (collector keeps versioned
  content; held members kept; blob queue keeps a project object; offboarding).
- ac-3: same file (sweep rule, batches, holds, grace restart, Site settings) + deletion plan tests;
  `packages/db/src/file-versions/retention.test.ts` (defaults and parsing).

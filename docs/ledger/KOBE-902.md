# KOBE-902: Threads panel: Clean up dormant threads

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-902-thread-cleanup` in `../Kaiju-wt902`
- **Depends on:** none

## Plan

- Server: `GET /v1/threads/idle` (own idle threads by place and cutoff) and
  `POST /v1/threads/trash` (bulk move to Trash), `services/server/src/threads/cleanup.ts`,
  routes `services/server/src/routes/threads/cleanup.ts`, OpenAPI in `openapi/threads.ts`.
- Delete's move factored into `moveToTrash()` (`threads/mutations.ts`): `trashThread` (per-thread
  Delete, audits `thread.trashed`) and `bulkTrash` both use it, so restore window, 30-day purge,
  ended remembered approvals and reader stream rechecks are one code path.
- Web: Clean up button + bar (`components/shell/thread-cleanup.tsx`), ticks and bold on the rows
  (`components/chat/thread-item.tsx`), API + texts (`lib/chat/thread-cleanup.ts`),
  `session.trashMany()`; fake server routes for tests.
- Guide: `chat/threads-panel.md` (new section), `whats-new.md`, a line in
  `reference/retention-and-deletion.md`.

## Decisions

- **Idle** = `threads.last_activity_at` before `now() - idle_days` (bumped by messages and runs,
  never by pin/archive/filing). Presets 30 d, 90 d (default), 6 months = 182 d, 1 year = 365 d,
  custom 1..3650 days. The server takes days, not a timestamp, so client clocks don't matter.
- **Place** follows the panel's node: `current` (own, unfiled, unarchived), `archived` (own
  archived, any folder) or a folder id (own unarchived threads in it). Deleted: the bar explains
  that Trash is not cleaned up.
- Excluded on the server: others' threads (also shared ones in a shared folder), Trash, test and
  eval threads, threads with a queued/running/waiting_approval run; pinned unless
  `include_pinned=true`. Pages of 500 oldest first; the web reads up to 5,000 and says "More than".
- **Bulk call**: zod body 1..500 uuids (duplicates count once); ONE `withTeam` transaction per call
  (a "batch" = a call of at most 500; the web sends more as several calls), each thread in its own
  savepoint so a held row (lock timeout) is skipped as `thread_busy` instead of failing the batch.
  Skips carry a reason (`thread_not_found`, `read_only`, `thread_busy`, `test_thread`).
- **Audit**: one `thread.bulk_trashed` {count, threadIds} per call for the threads it moved; no
  per-thread `thread.trashed`. Retry: already-trashed own threads are listed in `trashed` again,
  nothing new is audited (idempotent). `threadIds` is hidden from the Site audit view (`count` shown).
- Show only these renders the server's match list (title, last active) so matches beyond the loaded
  pages can be reviewed; the normal list bolds/ticks the loaded rows. Ticks are kept as an
  "unticked" set, so a new read (period, pinned toggle, place) ticks every match again.
- Running-thread exclusion is covered by the DB test (a `status: running` fake thread changes the
  rail in component tests).

## Open questions (for Chris or the coordinator)

- gate1 browser check (ac-5) is for the coordinator after deploy.

## Evidence (acceptance criteria → test or command output)

- ac-1: `apps/web/components/shell/threads-cleanup.test.tsx` (periods, bold + ticked checkbox +
  count, pinned excluded then included, custom days); DB `thread-cleanup.db.test.ts` (own only,
  pinned/running/trashed/archived/recent excluded, folders, paging, validation).
- ac-2: component test "Show only these … keeping the ticks".
- ac-3: component test "Move N to Trash asks once …" (Cancel sends nothing; only ticked moved);
  DB test restores a bulk-trashed thread; `remember-scopes.scopes.db.test.ts` "moved to Trash by
  Clean up, then restored" ends remembered approvals for good.
- ac-4: DB test "moves the caller's own threads, skips the rest, audits once and is idempotent"
  (another member's shared and private threads untouched) and the 500 cap.
- ac-5: checkboxes/radios/buttons are native controls with names ("Move <title> to Trash"), the
  count is a polite status, outcome announced in the panel's status region; guide updated.

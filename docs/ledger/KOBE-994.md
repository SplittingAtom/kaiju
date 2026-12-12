# KOBE-994: Runs stall in running after a Postgres failover

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (PR #923)
- **Branch / worktree:** `kobe-994` in `../Kaiju-wt994`
- **Related:** KOBE-967 (failover test that found it), KOBE-979 (NOTIFY coalescing; not touched)

## Root cause

Not an HTTP 503 retry: the run events go over the sandbox wire. A batch write cut by the
failover fails in `RunIngest` (`services/server/src/sandbox-wire/ingest.ts`); the ingest resets
to the durable cursor and asks the agent for the frames again with `resend` (at once for the gap
the next frame shows, then on a 250·2^n ms timer). The agent ignores a `resend` for seqs it
served within the last 2 s (`RESEND_DEDUPE_MS`, `services/sandbox-agent/src/wire/outbox.ts`).
Second failure inside the outage, both timed retries (0.5 s, 1 s) fall in that window and are
dropped; the turn had ended, so the agent sends nothing more and the server never asks again.
Failures stay below `maxIngestFailures`, so the wire is never dropped either: the run stays
`running` with its events stopped at the cut. Exactly the KOBE-967 log ("two ingest failures per
run and no more"). The CAS cursor already makes an outcome-unknown batch commit safe (a re-sent
batch that did land answers with the real cursor).

## Fix

- **Resend watch** (`ingest.ts`, `RESEND_WATCH_MS` 2.5/5/10/20/30 s, all above the agent's
  window): every `resend` arms a timer; if no frame from the asked seq arrives, ask again
  (forced); after `maxIngestFailures` unanswered asks drop the wire (`failed`), so the agent
  reconnects and resumes from the durable cursor via `hello`. Accepted frames or `close()` clear
  it. Server-side only: works with every deployed sandbox image; the agent's dedupe is unchanged.
- **Run watchdog** (run sweep): a `message` run still `running` (not `waiting_approval`, no stop
  pending) whose newest event (`run_events` at `last_seq`, else `started_at`) is older than
  `progressDeadlineMs` (60 min) is failed `no_progress` with a server message, re-checked under
  the thread and run locks; Pi gets an abort (durable `stop_mode`), the queue moves on like Stop.
  Also in Workspaces pending deletion (safe direction, like stops), without promoting the queue.
  No migration. Audited `run.failed_stalled` (`runId`, `threadId`, `idleMinutes`; review M).
- Review lows: the watch re-arms (uncounted) when it fires during a write; the whole connection
  stays the unit to drop (the only resume is `hello` on a new connection; same as the existing
  write-failure limit), documented on `#armWatch`.

## Decisions

- Watchdog deadline 60 min, tuning only (`RunTuning.progressDeadlineMs`, no env). Bash output
  while a command runs (`tool_execution_update`) is not stored, so a silent command over an hour
  ends the run; the agent guide says to run such jobs in the background. Signed off by Chris
  2026-12-11 (review of #923).
- `failed` (not `interrupted`): `interrupted` causes are a protocol enum; the member sends again.

## Docs

`docs/guide/reference/troubleshooting.md` ("The agent seems stuck": the new message),
`docs/guide/for-agents/working-in-a-sandbox.md` (an hour without a stored event ends the run).

## gate1 cleanup (read-only check 2026-12-11)

Nothing left to end: in load-c/load-d the 8 stalled runs were already `interrupted`
(`sandbox_lost`, 18:49 UTC, the D14 sweep once the load test's sandboxes were gone) and the 5
queued were `cancelled` by the deletion approval (`run.cancelled` reason `workspace_deletion`,
20:20-20:21). No run of those Workspaces is queued, running or waiting.

## Evidence

- Unit (fake agent with the 2 s dedupe, fake timers):
  `services/server/src/sandbox-wire/ingest-resend.test.ts`; red before the fix (cursor stuck at
  2, retries ignored), green after; also: drop the wire when never answered, no asks when
  nothing is owed, `close()` stops them.
- DB, real backend kills: `sandbox-wire.failover.db.test.ts` ends every app session
  (`pg_terminate_backend`) for 1.5 s while the agent sends the rest of a turn; red before (run
  stays `running` past 45 s), green after (completed, all text once, `sandbox_seq` 5).
- Watchdog: `services/server/src/runs/runs-watchdog.db.test.ts` (stalled leased run failed
  `no_progress` + `run.stop` abort + queue promoted; recent event keeps an old run;
  `waiting_approval` untouched; audit row; two replicas racing fail it once; stop pending left
  alone; pending-deletion Workspace: failed, queue not started). Existing `runs.db`, `app-cards.db`, `sandbox-wire.*.db` green.

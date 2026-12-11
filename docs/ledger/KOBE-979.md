# KOBE-979: Event stream NOTIFY lock and commit latency bottleneck

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** phase 1 in review (PR #922, review fixes applied); phase 2 (gate1 load rerun) waits for the coordinator's go
- **Branch / worktree:** `kobe-979` in `../Kaiju-wt979`
- **Related:** KOBE-966 (load harness, first measurement), KOBE-967 (CNPG, async replication),
  KOBE-994 (stalled runs after failover; sandbox-wire ingest, not touched here)

## Measurement (from code + KOBE-966 numbers)

- Every `appendRunEventsInTx` ran `pg_notify` in its transaction. The hot writer is the sandbox
  ingest (`sandbox-wire/ingest.ts` `#flush`): one `withAppendTx` per batch, flushed every 75 ms
  while deltas stream and at once on every non-delta event (message start/end, tool events,
  entries). gate1 history: ~81 `run_events` inserts per run, i.e. up to ~80 NOTIFYing commits per
  turn. KOBE-966 run 2: ~2.6 turns/s -> ~200 NOTIFYing commits/s against a ~290/s ceiling
  (Longhorn fdatasync ~3.5 ms, serialised by the notify-queue lock `object 0 of class 1262`,
  taken at pre-commit and held through the WAL flush).
- Other per-turn NOTIFYs (sandbox bus `cmd`/`res`, access hints, run start in the orchestrator's
  own `withTeam`) are a handful per turn: left as they are.

## Decisions

- **Post-commit, coalesced hints** (options 1 + 2 of the ticket). `withAppendTx` on a database
  with a hint sink (`deferRunHints`, installed by `createServerDeps` for the process's app pool)
  collects `{run, newest seq}` per transaction and hands them to the sink after COMMIT (also on
  `CommitOutcomeUnknownError`; never on rollback). Appends in other transactions (plain
  `withTeam` callers, tests' `withTeam`) keep the in-transaction NOTIFY.
- `event-stream/hint-notifier.ts`: one NOTIFY transaction in flight per process, one payload per
  run with its highest seq, sends at least `minIntervalMs` (20 ms) apart, the first after a quiet
  spell at once (no added latency when idle). One statement (`pg_notify` over `unnest`), chunks
  of 500. Failed send: hints kept (merged, highest seq wins), retried with backoff 250 ms -> 5 s,
  warned. At most 10 000 runs pending (dropped ones counted). `close()` flushes once.
- Why it is safe: hints were never trusted for content (readers re-read `run_events` under RLS
  from their cursor), so ordering and gaplessness come from the table, unchanged. A hint is sent
  only after its commit, so a listener never hears of an event it cannot read. A hint lost to a
  crash between commit and send delays an event until the reader's next read: every LISTEN
  (re)connect resyncs all streams (KOBE-967), and every stream re-reads at least every 60 s.
- Effect expected: append commits no longer take the notify lock, so concurrent streaming
  commits share WAL flushes (group commit) instead of queueing one fsync each; NOTIFYing commits
  drop from ~one per batch (~200/s at 30 sessions) to at most 50/s per server pod.
- **Not done:** adaptive delta batching (lives in `sandbox-wire/ingest.ts`, KOBE-994's area; with
  the lock gone the batch commits group-commit, revisit after phase 2 if commit rate still limits).
- **Option for Chris, not applied:** `SET LOCAL synchronous_commit = off` on the notifier's
  hint-only transaction (it writes no data; losing it on a crash costs one delayed read) would
  hold the notify lock for microseconds instead of an fsync. On the stream-event writes
  themselves it would lose the last few ms of deltas on a Postgres crash while the sandbox has
  been acked (it would not resend them): not recommended without resend-safe acks.

## Review fixes (Opus review of #922)

- M1: hints go out on a dedicated connection (`createDb`, max 1, `kaiju-server-hints` /
  `kaiju-scheduler-hints`; KOBE-967 guards: standby refused, lost connection dropped, next send
  reconnects). Counted: `HINT_CONNECTIONS` in `startup/db-budget.ts`, chart `$hints` for the
  scheduler, docs/install.md (defaults 90 -> 93 steady, ~165 peak).
- M2: run streams re-read after `quietReadMs` (3 s, checked every 1.5 s) without a read, so a
  lost hint (final event included) costs seconds, not the 60 s safety read. Run streams exist
  only while the run is active or its epilogue is open; workspace streams unchanged.
- L3: after commit `withAppendTx` asks the sink current at that moment; if it is gone or refuses
  (notifier closed), the committer sends the hint itself (logged on failure).
- L4: the notifier's timer chain runs in its own `AsyncResource` scope.
- L5: tests for unknown commit outcome, rollback, shutdown race, closed sink
  (`append-hints.test.ts`), async scope, dropped hints and a standby send (db test).

## Docs

`docs/install.md` (session cost table, measured section, replication note). No member, admin or
agent-facing behaviour changes: no guide page.

## Phase 2 plan (gate1, after go)

1. Deploy this branch's images (deploy script, `local-<sha12>`), helm values unchanged.
2. Reuse the stub provider steps of `e2e/load-chat.sh` with new Workspaces (load-a..d are pending
   deletion; e.g. `KAIJU_LOAD_WORKSPACES="load-e load-f"`): 10 x 3 for 300 s, then 20 x 3 (60).
3. Record send / first event / turn p95, lock waits (`log_lock_waits`, `pg_locks` sampling on
   class 1262), tx/s, NOTIFY commits/s (`pg_stat_statements` on `pg_notify` if loaded, else hub
   hint counts), compare with KOBE-967 run A (222 / 291 ms).
4. Cleanup per KOBE-966: deactivate load members, remove stub alias/provider/namespace and the
   Bifrost egress rule; request deletion of the new Workspaces (Chris approves).

## Evidence (acceptance criteria -> test or command output)

- Unit: `event-stream/hint-notifier.test.ts` (coalescing, idle send at once, one in flight and
  spacing, retry merge + backoff, pending cap, chunking, close flush).
- DB: `event-stream/deferred-hints.db.test.ts` (no NOTIFY inside append transactions, rollback
  sends nothing, one hint per run per transaction; hints only after their events are readable,
  coalesced, never backwards, ending at the newest seq; two replicas stream all 51 events in
  order). Existing `event-stream.db.test.ts` (resume gapless under concurrent appends across
  replicas, NOTIFY delivery) and `sandbox-wire.runs.db.test.ts` pass on the new path.

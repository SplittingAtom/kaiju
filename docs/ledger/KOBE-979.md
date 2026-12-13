# KOBE-979: Event stream NOTIFY lock and commit latency bottleneck

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** phase 1 merged (#922); phase 2 done on gate1 2026-12-12 (results below); deletion
  of Workspaces load-e / load-f waits for Chris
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

## Phase 2 results (gate1, 2026-12-12, build 121126-3, main 6b676552e705, CNPG 3 instances async)

Harness `e2e/load-chat.sh`, stub model, 300 s, 40-line answers, ~3 s think, new Workspaces
`load-e` / `load-f` (`KAIJU_LOAD_WORKSPACES`). NOTIFY counts: a psql LISTEN on the primary for 240 s
inside each measured window. "Append txs": distinct `(run_id, created_at)` in `run_events` of the
load Workspaces in the same window, i.e. the NOTIFYing commits the old design would have made.

| Run                            | Turns | Errors | send p95 | first event p95 | turn p95 | list / thread read p95 | Peak conns | Lock waits peak | tx/s |
| ------------------------------ | ----- | ------ | -------- | --------------- | -------- | ---------------------- | ---------- | --------------- | ---- |
| KOBE-967 A (old hints, 10 x 3) | 858   | 0      | 222 ms   | 291 ms          | 9.7 s    | 64 / 64 ms             | 50         | 4               | 875  |
| 30 sessions (10 x 3)           | 872   | 0      | 169 ms   | 221 ms          | 9.2 s    | 62 / 59 ms             | 53         | 0               | 899  |
| 60 sessions, 10 x 6            | 915   | 0      | 235 ms   | 332 ms          | 25.6 s   | 92 / 98 ms             | 56         | 0               | 872  |
| 60 sessions, 20 x 3            | 1207  | 0      | 1696 ms  | 2183 ms         | 17.7 s   | 880 / 833 ms           | 59         | 0               | 1052 |

- Every answer was the stub's; all turns completed; 0 deadlocks; no `still waiting for` lock log
  line on the primary in any run (KOBE-966 run 2: 137 waits over 1 s, nearly all on the notify lock).
- Hints: 30 sessions 17 261 run-event payloads / 17 079 append txs in 240 s (~71/s, i.e. one hint
  per append: a run flushes every 75 ms, so the 20 ms window rarely merges two of one run; the win
  is that they ride in at most one NOTIFY transaction per pod per 20 ms, outside the append
  commits). 60 (20 x 3): 21 978 / 22 060 (~92/s). Sandbox bus: ~6-8/s.
- 10 x 6 is bound by each member's single sandbox (first text p95 23 s, turns barely up): not a
  database result. 20 x 3 is the real 60-session run.
- **Next limit at 60 sessions: Postgres CPU**, not locks or connections. The primary averaged
  1.35 cores (1.45 peak per minute) against its 2-CPU limit, with CFS throttling in ~3 of 10
  periods/s (30 sessions: 1.12 cores, 0.3-0.4/s); the server pods were at ~0.7 core each. Reads
  (thread list, thread read) and send slowed together. Follow-up: profile the hot statements
  (`pg_stat_statements` is not loaded on gate1) and/or raise `postgres.cnpg.resources`.
- `synchronous_commit=off` on the hint transaction: not worth asking for now. No lock waits were
  left at 30 or 60 sessions; the hint commits are at most ~50/s per pod and off the append path.
  Revisit only if lock waits on class 1262 reappear at higher load.

Changes on gate1 (all reverted): Helm rev 81 added the Bifrost egress rule to `kaiju-load-llm`
(values backup `v.yaml.bak-pre-load-979`, overlay `v-load-979.yaml`), rev 82 restored the backup
values (checked equal). Cleanup: 20 `load-*@load.test` members deactivated, stub alias and provider
removed, namespace `kaiju-load-llm` deleted, deletion of **load-e** and **load-f** requested
(waits for Chris; earlier load-a..d still pending too). CNPG healthy, 3/3, primary unchanged.

## Evidence (acceptance criteria -> test or command output)

- Unit: `event-stream/hint-notifier.test.ts` (coalescing, idle send at once, one in flight and
  spacing, retry merge + backoff, pending cap, chunking, close flush).
- DB: `event-stream/deferred-hints.db.test.ts` (no NOTIFY inside append transactions, rollback
  sends nothing, one hint per run per transaction; hints only after their events are readable,
  coalesced, never backwards, ending at the newest seq; two replicas stream all 51 events in
  order). Existing `event-stream.db.test.ts` (resume gapless under concurrent appends across
  replicas, NOTIFY delivery) and `sandbox-wire.runs.db.test.ts` pass on the new path.

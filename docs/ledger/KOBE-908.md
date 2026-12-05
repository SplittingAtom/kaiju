# KOBE-908: Flaky DB test: startup/server.db.test.ts leaves a pg-pool connect timer after stop

- **Status:** in review (PR #833)
- **Branch / worktree:** `kobe-908-startup-flake` in `../Kaiju-wt908`
- **Depends on:** none

## Root cause (ac-1)

Not one job but the pattern every advisory-lock job shares. Each lock-guarded job takes a
session-level `pg_try_advisory_lock` on a connection **checked out of the query pool** and holds it
for the whole pass, while the pass itself queries on further pool connections:
`createPgReconcileLock` (smart starters, deletion notices, workspace deletion, git health, git
mirror, memory reminders, late scan, team reconciler, skill mirror, skill eval reaper, offboarding,
connector refresh, …) plus the hand-rolled ones in retention, the skill rescan, Default sync, hash
recompute and usage snapshots.

`startServer` starts all of them at once, and the query pool has 10 connections. Once the DB is
slow (CI runs DB test files in parallel), 10 lock holders each own a connection and wait for an
eleventh: a deadlock that lasts until the pool's 10 s acquire timeout fails the queued connects
(`timeout exceeded when trying to connect`). `stop()` waits for each job's pass for at most 8 s
(`JOB_STOP_TIMEOUT_MS`), then closes the pool. pg-pool's `end()` never serves or rejects queued
connects, so their 10 s acquire timers (`timeout 10000 ms at BoundPool.connect`) outlive the stop:
the timer the test found. The same deadlock costs a production replica 10 s of failed first passes
at every start.

Evidence gathered before the fix (temporary instrumentation, not committed): a patched
`Pool.prototype.end` printed the connects still queued when the pool closed, with `idle=0
total=10 max=10`, from `scanTeams` inside `SmartStartersJob`, `DeletionNoticesJob`,
`GitHealthJob` and `GitMirrorJob` passes, each running inside `reconcile-lock.ts runExclusive`; the
failing-to-be test took 8010 ms (exactly the stop timeout) under parallel DB load.

## Fix

`services/server/src/lock-connections.ts`: `connectForLock(pool)` hands out the lock connection
only while fewer than half of the pool's connections (at least one) are held for locks; a further
lock holder waits in the process for a slot. The pool always keeps connections free for the lock
holders' own queries, so every pass finishes and `stop()` returns once they have. All six lock
sites use it (`createPgReconcileLock`, retention, rescan, Default sync, hash recompute, usage
snapshots).

### Review fixes (Opus review of PR #833)

- **Nested locks (HIGH):** the connector refresh pass holds its own lock and takes each
  connector's lock on the same pool. With one slot (pool of 2 or 3), the inner lock would have
  waited forever for the slot its own outer lock held. The API is now `withLockConnection(pool,
work)`: an `AsyncLocalStorage` marks the holder's async context, and a lock taken inside that
  work skips the cap (it still takes its own connection). Unrelated holders still queue.
  Tests: a unit test (one slot, nested lock) and `reconcile-lock.db.test.ts` (pool of 3: outer
  lock, inner lock, a query inside). Without the bypass the DB test times out after 10 s.
- **Acquire timeout (MEDIUM):** waiting for a slot ends after the pool's `connectionTimeoutMillis`
  (10 s by default) with pg-pool's own error, `timeout exceeded when trying to connect`. Callers
  (admin reprobe, skill mirror) and `isRetryableConnectError` already handle that error. Each
  background job already catches it, logs it and retries on its next tick, as it did for pg's own
  timeout. There is a unit test with fake timers.
- **Setup lock (LOW):** `routes/setup.ts` now destroys the connection when the unlock fails
  instead of returning it to the pool.
- Limit (unchanged by this PR): a nested lock plus a query inside it needs three connections, so
  that pattern cannot run with `KAIJU_DB_POOL_MAX` of 2 or less.

## Tests

- RED then GREEN: `server.db.test.ts` "stops every job on its own with a small query pool
  (KOBE-908)": `KAIJU_DB_POOL_MAX=2` deadlocks deterministically without the fix (10.2 s, the stop
  timeout logged, acquire timeouts from every lock job); with it, 0.3 s and no late stop.
- `lock-connections.test.ts`: slot limit, waiting holder, slot freed on a failed connect, double
  release counted once.
- Affected DB suites (retention, reconcile lock, skill rescan/Default sync/hash checks, startup):
  32 files, 338 tests pass.

## Docs

No guide change: nothing a member, admin or in-sandbox agent sees or can do changes (internal
connection scheduling of background jobs).

## Evidence (ac-2)

`src/startup/server.db.test.ts` (all 6 tests) run 30 times in a row with the fix: **30/30 passed**
(each run 29–44 s). Load alongside it the whole time: 8 busy-loop CPU burners on the 12-core host,
plus 3 more loops running the same file at once against the same dev Postgres. That parallel
DB load is what produced the queued connects at pool end before the fix. Script: one
foreground loop of `npx vitest run --config vitest.db.config.ts src/startup/server.db.test.ts`
that stops at the first failure. The load processes were killed afterwards.

After the review fixes (nested bypass, slot timeout), the same loop ran again under the same load
on the revised code: **30/30 passed**.

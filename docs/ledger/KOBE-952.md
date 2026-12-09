# KOBE-952: Flaky test: model-gateway budget timing tests fail under load in pnpm verify

- **Status:** in review (PR #892)
- **Branch / worktree:** `kobe-952-gateway-budget-flake` in `../Kaiju-wt952`
- **Depends on:** none

## Cause

Not wall-clock timing at first: **other test files wrote site-wide spend into the file's
database mid-test.**

- `services/model-gateway/vitest.db.config.ts` sets `fileParallelism: false`, so all DB files
  share one throwaway database (global setup) on the assumption that only one runs at a time.
- Vitest 5 applies `VITEST_MAX_WORKERS` _after_ `fileParallelism` (`vitest/dist/chunks/index.*.js`:
  `fileParallelism === false` sets `maxWorkers = 1`, then `if (process.env.VITEST_MAX_WORKERS)
resolved.maxWorkers = ...`). `turbo.json` passes the variable through, and the agents' VM sets
  `VITEST_MAX_WORKERS=2`, so locally two DB files ran side by side in one database. CI does not
  set it, which is why only local `pnpm verify` runs failed.
- `two-replicas-site.db.test.ts` measures **site-wide** state (`site_model_spend_daily`,
  `site_budget_reservations`), which every team in the database feeds. `budget.db`,
  `server-call-budget.db` and `two-replicas.db` write `run_usage` for their own teams, and that
  spend landed in the site counters in the middle of a test.
- Failure shapes caught with diagnostic assertions (package `test:db`, `VITEST_MAX_WORKERS=2`):
  KOBE-286 test `expected 2059 to be 2000` (59 foreign tokens), and `round 2, member 4: expected
{ ok: false, status: 402 }` (budget used up after 14 calls). When the KOBE-278 test's admits
  were refused that way, its holds (60 s TTL) stayed live, and the next tests' wait for "no live
  hold" (20 s cap) failed as well: hence 1 to 3 failures per run.
- Rate: 3 failures in 46 package runs with no extra load of mine, 0 in 20 under heavy extra
  load (6 CPU burners and the `@kaiju/db` DB suite). How often it fails depends on how the files
  line up, not on CPU load. The file alone passed 18 of 18 runs (no other file to collide with).

Also wall-clock dependent (ac-1), although not seen failing on its own: the crash test waited for
real 3 s TTLs and accepted its result only if its admits finished within 3 s (4 attempts, 30 s
test timeout). Through a TCP proxy that adds 60 ms per packet it timed out, and so did the
KOBE-286 test after it. The gates' spend caches ran on `Date.now`, and the load test stopped after
a 20 s cap.

Side finding: the shared dev Postgres crashed (signal 11, then recovery) at 14:35 UTC and
23:17 UTC the day before, during other lanes' `restore` tests. Runs during recovery fail at
connect, which is a different failure from this one.

## Fix (test only, no production change)

- The file creates **its own database** (`createTestDatabase(testServerUrl())` in `beforeAll`,
  dropped in `afterAll`), so no other file can write site spend or holds into it, whatever the
  worker count. A comment in `vitest.db.config.ts` explains the override.
- **No wall clock:** both gates take `now` from a test clock. The load test moves it one step
  (25 ms) per admit attempt: it runs until the budget is used up, then two cache lifetimes more,
  with an attempt cap instead of a 20 s cap. The KOBE-278 test moves the clock by one cache TTL
  instead of sleeping. Pacing sleeps became `setImmediate` yields.
- **Crash test:** the crashing replica's holds get a 10 min TTL, so none can expire during the
  test. The test checks in SQL that each of the 21 holds expires exactly one TTL after the
  database clock at its reserve (between `before + TTL` and `after + TTL`), sees the healthy
  replica get a 429 `too_many_calls_in_flight`, and then lets one TTL pass for those holds
  (`expires_at - TTL`, all now before `after`). No hold is live and the budget admits again. The
  retry/attempt machinery is gone.
- `fresh()` asserts no live hold instead of polling for up to 20 s. `afterEach` deletes leftover
  site holds, so one failed test cannot fail the next ones.
- Clearer failures: `admitAll` and the late decisions use `toMatchObject` with labels (the old
  `expected false to be true` hid the decision).

Coverage kept: overshoot of at most one call across stale caches on two replicas, the KOBE-278
stale spend read refused, crashed holds blocking (429, not 402) and then expiring on the database
clock with no live row, and KOBE-286.

## Open questions (for Chris or the coordinator)

- The same `VITEST_MAX_WORKERS` override disables `fileParallelism: false` in
  `packages/db`, `packages/cli`, `services/egress-proxy` (`vitest.db.config.ts`) and
  `services/server/vitest.eval.config.ts`. They were not changed here; a follow-up could make those
  configs drop the variable (or document it) if their files really need to run one at a time.

## Docs

No guide change: test-only, nothing a member, admin or agent sees changes.

## Evidence

- `pnpm verify` (2026-12-09, `VITEST_MAX_WORKERS=2`): green, model-gateway `test:db` 32/32.
- ac-1: see Fix. `grep -n "sleep\|Date.now" two-replicas-site.db.test.ts` finds nothing.
- Through a TCP proxy adding 60 ms per packet: 2 of the old file's 4 tests failed (the crash test timed out at
  30 s and took the KOBE-286 test with it); the new file passed all 4.
- ac-2: **50 of 50** consecutive runs of the whole package
  (`vitest run -c vitest.db.config.ts`, 7 files, 32 tests) with `VITEST_MAX_WORKERS=2`, so files
  ran side by side as they did when it failed (2026-12-09 09:24 to 09:45 local). Load at the same
  time: 4 CPU burners (`node -e 'for(;;){}'`), the `@kaiju/db` Postgres suite run back to back on
  the same dev Postgres (2 workers), and the other agents' lanes on the VM (load average 6 to 8 on
  12 cores). Before the fix the same package runs failed 3 times in 46.

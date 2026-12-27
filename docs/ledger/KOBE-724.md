# KOBE-724: Tests: replace fixed sleeps with condition waits / fake timers in the flakiest files (review CODE-30)

- **Status:** merged (PRs #651, #661); earlier: in review (group 58, branch `group-58-flaky-tests` in `../Kobe-g58`)
- **Depends on:** none

Rule followed: for each flake, product race or test race decided from the code; no timeout raised,
no sleep or retry added, no assertion weakened.

## Merge-queue flakes

### `packages/db/src/budget-reservations.db.test.ts` "an expired reservation does not count…" — test race

CI run 44879763740: `expected 'ok' to be 'full:0'`. `kobe_reserve_budget` (latest body in
`drizzle/0152_reserve_full_holds.sql`) judges every hold under the team advisory lock with
`expires_at > clock_timestamp()` in one statement, and writes `expiry` from the call's TTL. Expiry
is a wall-clock TTL by design (a crashed replica's hold lapses by itself); at the boundary a hold is
either live or not at that statement's clock: no race in the function. The test reserved with a
**100 ms** TTL and expected the _next_ call to still see it: on a loaded runner the second call came
more than 100 ms later, the hold had legitimately expired, and the reserve returned `ok`.
Fix: the hold is reserved with the default 60 s TTL (so `full:0` is certain), then its `expires_at`
is set explicitly to one second ago (inside the minute before the reserve-time sweep removes it);
the next reserve is `ok` and the expired row is checked by its call id (stronger than the old
"more than one row" count). No sleep.

### `services/model-gateway/src/budget-gate.test.ts` "holds a settled reservation…" — test race

The heartbeat is `setInterval(extend, heartbeatMs)` in `BudgetGate.releaser`, cleared on release;
the release of a written call extends once more. Correct. The test used real 10 ms intervals and
expected at least two beats inside a 60 ms real sleep: when the event loop is starved (full
`pnpm verify`), Node runs an overdue interval once and then the overdue 60 ms timeout, so one beat
is seen. Fix: fake `setInterval`/`clearInterval` for that test; exact counts (3 beats in 30 ms,
+1 on release, none in the next 1 000 ms).

## Fixed sleeps (CODE-30)

All test races (the sleeps stood in for a condition or a "does not happen" window); product code
unchanged.

- `services/server/src/trace-spans.db.test.ts` (8 sleeps): sandbox span frames are handled
  synchronously on receipt (`connection.ts` `#onTraceSpans` → `TraceIntake.accept`), and each frame
  moves the wire counters (`traceFramesDropped`, or per span `traceSpansRelayed`/`traceSpansDropped`).
  "Nothing exported" checks now wait until the counters show the frames handled, then flush the
  relay and assert; the late-frame test waits for `runsCompleted` (the run's lease ended) instead
  of 200 ms; polling loops became `vi.waitFor`.
- `services/sandbox-agent/src/notebook/manager.test.ts` (9): the fake bridge records each cell it
  runs (`control.executed`); "the cell is running" waits on that, "the idle kernel stopped" waits on
  `control.killed`. The package's `until` moved to `src/testing/until.ts` (re-exported by the
  harness) so unit tests use it without the harness.
- `services/server/src/event-stream/stream.test.ts` (7): epilogue "still open" checks read
  keep-alives until the stream has re-read the log once more (a re-read is what would end it);
  read-ahead check on fake timers; slow consumer and in-flight read via `vi.waitFor`; the 1 s race
  guard dropped (the stream must end inside the test's timeout, long before the 60 s periodic
  recheck); the writer's 1 ms pacing is a `setImmediate` yield.
- `services/model-gateway/src/gateway.test.ts`: not touched (being split on another branch).

### Skipped: `apps/web` `rail-pickers.test.tsx`, `rail-tabs.test.tsx`, `app-context.test.tsx`

Most of their sleeps are "nothing was sent / no second save" windows across assistant-ui's async
send path and the debounced preferences save. A deterministic version needs fake timers that
Testing Library's `waitFor` and user-event cooperate with, which means changing the shared setup
(`apps/web/vitest.setup.ts`, off limits: changed on another branch) or the chat test helpers being
refactored now. Left for a follow-up once those branches land.

## Added: `e2e/browser/tests/artifact-frame.spec.ts` (KOBE-690 browser spec) — test bug

On the test install the workspace frame's probe reported
`{ rtc: "undefined", dc: "undefined", probe: "kobe-690-probe" }` and the spec expected exactly
`{ rtc, dc }` with `toEqual`: WebRTC was blocked as intended; the extra key is the probe's own
marker (`probeFrame` resolves the posted message, which always carries it). Both frames load the
same probe document and go through the same `probeFrame`, so the artifact case would have failed
the same way (it never ran: the workspace case failed first). Now the `Report` type includes
`probe` and both frames are checked against one `BLOCKED` value
`{ probe: "kobe-690-probe", rtc: "undefined", dc: "undefined" }`: the probe script ran, and found
neither `RTCPeerConnection` nor `RTCDataChannel`. Not runnable here (needs the test install):
verified on the next deploy.

## Docs

No `docs/guide` change: tests only.

## Evidence

Consecutive single-file runs (all after the change):

| File                                                  | Alone | Beside another db file                                  |
| ----------------------------------------------------- | ----- | ------------------------------------------------------- |
| `packages/db/src/budget-reservations.db.test.ts`      | 30/30 | 1/1 (beside memory-learn-pass, and beside the 770 loop) |
| `services/model-gateway/src/budget-gate.test.ts`      | 30/30 | n/a (unit)                                              |
| `services/server/src/trace-spans.db.test.ts`          | 30/30 | 1/1 (beside the budget-reservations loop)               |
| `services/sandbox-agent/src/notebook/manager.test.ts` | 30/30 | n/a (unit)                                              |
| `services/server/src/event-stream/stream.test.ts`     | 30/30 | n/a (unit)                                              |

Note: `services/sandbox-agent/src/models/runtime-dir.test.ts` fails 2 tests when `TMPDIR` is a
group-writable, non-sticky directory (it checks exactly that); it passes with the default
`TMPDIR`. Environment, not these changes.

---

## Web part: KOBE-724: Tests: replace fixed sleeps with condition waits / fake timers (web part)

- **Status:** in review (group 61, branch `group-61-web-splits-protocol`); the server-side files
  of this ticket are done on another branch
- **Branch / worktree:** `group-61-web-splits-protocol` in `../Kobe-g61`

## Decisions

No fixed `setTimeout` wait is left in `apps/web/components/shell/rail-tabs.test.tsx`,
`apps/web/components/shell/rail-pickers.test.tsx` or `apps/web/components/apps/app-context.test.tsx`:

- A sleep before a "nothing happened" check waits instead for the state that ends the decision:
  the rail's `data-settled` (stored tab and picker applied), an app frame's bridge attached (its
  opening done), the picker frame on screen, the insert marker shown, the Files region unhidden
  once the apps list is read.
- A sleep after a key press or click is `act(async () => {})` (React work and microtasks
  flushed) plus a check that the composer still holds its text (a send would have cleared it).
- The debounced-save check no longer waits 900 ms: a later change must arrive as the second
  save, so a second save queued by the burst would fail it.
- The insert settle time (`INSERT_SETTLE_MS`, read from `Date.now()`) uses a faked `Date`
  (`vi.useFakeTimers({ toFake: ["Date"] })`, timers stay real) and `vi.setSystemTime`, instead
  of an 800 ms real wait; "a reflex keystroke right after the insert" is now exact.
- User-facing docs: none needed (tests only).

## Evidence

- ac-1: `grep -n setTimeout` finds nothing in the three files.
- ac-2: each file passed 20 consecutive single-file runs
  (`for i in $(seq 20); do pnpm --filter @kobe/web exec vitest run <file> || break; done`).

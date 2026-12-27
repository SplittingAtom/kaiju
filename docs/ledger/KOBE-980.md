# KOBE-980: CI flakes that bounce PRs out of the merge queue

- **Status:** merged (PR #925)
- **Branch / worktree:** `kobe-980-ci-flakes` in `../Kaiju-wt980`
- **Depends on:** none

## Plan

1. memory-review DB test: near_duplicate 409 (similarity 0.611) on the seeding POST.
2. db-server shards at 10–15 min against a 15-min limit (one timeout, PR #923).
3. Gate 2 `replicas` step failed across UTC midnight (PR #923, `got [-1000051]`).
4. k3d node restart "did not receive an exit event" (PR #916 queue); Gate 4 U1 invite
   "fetch failed" (PR #908 queue).

## Decisions

- 1: `unique()` in `memory-review.db.test.ts` now appends the whole UUID, not 8 hex characters.
  With 8, the label's trigrams dominated (~0.53 between two statements of one label) and two
  shared hex trigrams crossed the 0.6 threshold. A new test asserts two `unique()` statements of the
  same label stay below 0.4 in Postgres. No save-anyway flag: the test is not about lint.
- 2: db-server runs as 3 shards (was 2); the 15-min limit stays. The required check is `db`,
  which reads the matrix result, so branch protection needs no change.
- 3: `e2e/gate2/day.sh` `utc_day_wait`: the replicas step waits until 5 s past midnight when
  fewer than 3 min of the UTC day are left (server pod clock). Freezing the date in the ledger
  read alone would not help: the gateway's daily budget itself resets at midnight.
- 4: `scripts/lib/retry.sh` (`retry <n> <delay> cmd…`, doubling delay) around `docker restart`
  of the nodes and around `k3d cluster create` (a failed create is deleted, registry too, before
  the next try). `e2e/lib/connection-retry.mjs` retries only connection errors (undici
  "fetch failed", ECONN*/socket codes) with backoff; pasted into the Gate 4 client and used by U1's
  invite.
- Docs: none; CI and test harness only, nothing a member, admin or agent sees.

## Evidence

- `e2e/gate2/sandbox.test.sh` (UTC day boundary cases), `scripts/lib/retry.test.sh`,
  `node --test e2e/lib/connection-retry.test.mjs`: all run in CI's static job (new step).
- `memory-review.db.test.ts` run alone against the dev Postgres: see PR.

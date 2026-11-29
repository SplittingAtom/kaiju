# KOBE-853: three flaky tests

Test-only change; no retries added; no product or SQL behaviour changed.

## Root causes and fixes

1. `services/egress-proxy/src/git/real-git.test.ts` larger-repository case. The test seeds an
   ~21 MB repository (64 files), commits, pushes, clones and fetches through the proxy: a dozen
   git processes and ~6 s alone, so a loaded runner (merge queue, parallel verify) crossed its
   10 s budget (10.7 s in PR #748). Fix: halve the fixture (32 files, ~10.8 MB, ~3 s alone) and
   give the test an explicit 60 s timeout sized for load. It still proves what M1 asks: every
   exchange is "allowed" and the relayed bytes stay under raw/4 (here 435 KB of 10.8 MB), so no
   Content-Encoding reaches git and the pack is not inflated.
2. `services/egress-proxy/src/git/wire.test.ts` "streams 50 MB without a needle". The timing
   assumption is the 5 s default test timeout against pure CPU work (50 MB of random bytes
   generated, scanned and sha256-hashed twice, ~0.7 s alone). At load ~22 the CPU share fell
   far enough to exceed it. Fix: explicit 60 s timeout with the reason in a comment; the 50 MB
   size is kept because it is what proves the constant hold-back tail.
3. `packages/db/src/budget-reservations.db.test.ts` extend case. The live hold had a 200 ms ttl
   and the test slept 120 ms before extending it, then 200 ms more; on a slow runner the
   "live" hold expired before `kobe_extend_budget` ran (`expected +0 to be 1`), since the
   function (correctly) never revives an expired hold. Fix: no sleeps. Both holds are reserved
   normally, then their `expires_at` is set from the DB clock (`now()`): live +30 s, dead
   -1 minute. The test then asserts extend returns 0 for dead and 1 for live, that live's
   expiry moved by more than 20 s (extended to ~60 s out) while dead's is unchanged, and that
   the extended hold still counts (`full:0`). Margins are tens of seconds, so no load pause
   matters. The functions are untouched; no real bug found.

## Repeat-run evidence (local, 12 cores, TMPDIR=~/tmp)

- wire.test.ts + real-git.test.ts, 20 consecutive runs: 20 pass, 0 fail. A parallel
  `vitest run` of `@kaiju/server` (4725 tests) covered only the first runs (it finished
  early), so most ran at load ~2-3, not the ~22 of the original failures; the fix rests on the
  analysis above plus the margin (60 s vs 0.7 s / 3 s), not on reproducing the failure.
- budget-reservations.db.test.ts, 20 consecutive runs with a second `@kaiju/server` vitest run
  going in parallel (load ~3): 20 pass, 0 fail. The extra job was stopped afterwards.

## Docs

No `docs/guide` change: nothing a member, admin or in-sandbox agent sees or can do changed.

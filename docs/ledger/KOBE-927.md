# KOBE-927: Faster CI and local verify: run only what a change affects

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #849); earlier: in review (PR #TBD)
- **Branch / worktree:** `kobe-927-affected-ci` in `../Kaiju-wt927`
- **Depends on:** none (KOBE-721 split, KOBE-300 db shards, KOBE-823 uncached guards kept)

## Plan

One repo, one pipeline (decision 2026-12-06). One planner, `scripts/affected/plan.mjs` (rules in
`lib.mjs`, tests in `plan.test.mjs`), drives both `pnpm verify` and CI on a push; `pnpm
verify:full`, the merge queue and `main` run everything.

## Decisions

- **What counts as affected.** Changed files against the merge base with `origin/main`
  (committed, staged, unstaged, untracked). A file in a workspace package seeds it; Turbo adds its
  dependants (`turbo ls --filter=...<pkg>`, plus Turbo's own `--filter=...[<base>]`). A file
  outside every package seeds a FULL run, except ticket ledgers (`docs/ledger/**`). Review
  (coordinator, 2026-12-07): other docs also fail closed, since tests build `docs/` paths from
  variables (`join(root, dir)`) that the reader scan cannot see.
- **Cross-folder reads.** Turbo knows imports, not files a test reads from another folder (the
  server's tests read `charts/kaiju/values.yaml`, `docs/install.md`, ...; turbo marks a
  `docs/install.md` change as affecting nothing). So a changed package's folder, or a changed
  doc's path and folders, also seed every package whose tracked sources name them (Markdown and
  whole-line comments aside). Derived on every run, nothing hand-listed: a new read is picked up
  by itself. Bare top-level names ("docs", "README.md") count only where a path from the repo root
  is built (`../docs`, `${ROOT}/docs`, `join(ROOT, "docs")`), else every `"docs"` string matched.
  Known gap: a read built without the folder's name (e.g. `../protocol/` from a sibling) is not
  seen; none exist today (checked with git grep); the merge queue's full run is the backstop.
- **Always run (ac-3, KOBE-823).** `ALWAYS_TEST = ["@kaiju/db"]`: its unit tests are the
  repo-wide guards (team setters, run_usage retention, audit events, uncached guard); they scan the
  whole tree, so anything could break them: they run on every plan, locally and in CI's `unit`.
  `DB_GUARD_FILES` (`catalog`, `probe`, `team-deleting-guards` `.db.test.ts`, ~12 s) run on every
  local verify with a database; the rest of `@kaiju/db`'s `test:db` (148 files, ~8 min) only when
  `@kaiju/db` is affected (first cut ran it always: the web-only verify was then 8 min, all of it
  that suite). The shell guards (public hygiene, site wording, rename,
  licence) run on every verify and in `static`, which ignores the plan. `turbo.json` unchanged.
- **CI.** New `plan` job (full history, ~1 min). `static` unchanged, never waits on the plan.
  `unit` tests the plan's packages minus the web; Pi install, privilege-separation and OpenAPI
  steps only when the sandbox agent / server is affected. `db-core` and `db-server` run only when
  a package with a `test:db` script is affected (derived from package.json scripts). The required
  checks `checks` and `db` still run `always()` and accept a skip only when the plan said so (a
  failed plan fails them). `merge_group` and pushes to `main` force `--full`.
- **Web shards (ac-4, scope 4).** Measured (merge-queue run 47678521894, 2026-12-06): `unit`
  15 min, of which `@kaiju/web:test` took 688 s (server 236 s, next 192 s). The bottleneck, so
  `unit-web` runs the web's vitest in 3 shards (`--shard`), only when the web is affected.
- **Local verify** formats only the changed files (formatting is per file; a prettier config
  change is outside every package, so FULL), then one `turbo run lint typecheck test` over the
  plan, then `test:db`, then licences. `verify:full` is the old chain plus the planner's tests.

## Merge-queue batching proposal (ac-4; NOT applied, for Chris and the coordinator)

Today (ruleset "main: merge queue", read-only check): `max_entries_to_build 2`,
`max_entries_to_merge 5`, `min_entries_to_merge 1`, `min_entries_to_merge_wait_minutes 1`,
`ALLGREEN`, required `checks`, `db`, `images`, `k3d`.

Proposal: `min_entries_to_merge 2`, `min_entries_to_merge_wait_minutes 5` (a lone PR still merges
after 5 min), `max_entries_to_merge 3`, `max_entries_to_build 3`, keep `ALLGREEN` and `MERGE`.
Lanes land 2-3 PRs at a time, so one full run then covers 2-3 PRs instead of one each; a red group
is re-run without the failing PR. Cost: up to 5 min extra wait for a lone PR, and a flaky test
now holds 2-3 PRs. Settings to change: Settings > Rules > "main: merge queue".

## Accepted as is (coordinator review, 2026-12-07)

- CI on a push skips the catalog/probe/team-deleting suites when no package with Postgres suites
  is affected; the merge queue and `main` still run them, and local verify always does (with a DB).
- An untracked file at the repo root makes local verify run full (fails closed).

## Open questions (for Chris or the coordinator)

- Apply the batching proposal above?
- `packages/db/src/audit-upgrade.db.test.ts` hit its 60 s hook timeout twice in a full local
  `test:db` (2026-12-07, shared dev Postgres busy with other lanes); it passes alone in 35 s and
  this branch does not touch packages/db. Worth a look if it recurs on CI.

## User-facing guide

No `docs/guide` change: developer tooling only (verify scripts and CI); nothing a member, admin
or in-sandbox agent sees or can do changes. Developer docs updated: `docs/parallel-work.md`
(verify vs verify:full and CI rules), `docs/agent-prompt.md`, `README.md`.

## Evidence (acceptance criteria → test or command output)

- **ac-1** `scripts/verify.sh` (`pnpm verify`), `verify:full` = old chain; plan tests "pnpm
  verify keeps every repo-wide guard". Timings below.
- **ac-2** `.github/workflows/ci.yml` (plan, gating, `checks`/`db` logic); plan test "ci.yml:
  full suite in the merge queue and on main ...". CI runs below.
- **ac-3** `plan.test.mjs`: protocol and db changes reach server, db, web and the db jobs
  (fixture and real graph); guards and probe suite on every plan; files outside packages → full;
  every workspace package folder known; chart values reach the server (cross-folder read).
- **ac-4** batching proposal above; web shards justified by the measurement above.
- **ac-5** docs listed under "User-facing guide".

### Timings

Local, GSD VM, dev Postgres set, one web-only change (`apps/web/lib/...`), under the verify lock,
Turbo's shared local cache warm from earlier runs (helps the old chain more than the new):

| run                                     | wall              | where the time went                          |
| --------------------------------------- | ----------------- | -------------------------------------------- |
| before: old `pnpm verify` (verify:full) | 1783 s (29.7 min) | `test:db` of every package 23 min; web tests |
| after: `pnpm verify`, web tasks run     | 235 s (3.9 min)   | web lint/typecheck/test 3 min, guards, probe |
| after: `pnpm verify`, all replayed      | 41 s              | guards, uncached `@kaiju/db` tests, probe    |

CI (before): push run 47675053982 16.5 min, merge-queue run 47678521894 15.2 min (`unit` the
longest, its web tests 688 s). After, full suite on this PR (ci.yml changed, run 47779072192):
11.7 min to the last required check; `unit` 7.9 min, `unit-web` shards 2.9-3.3 min, `static`
4.3 min, db-server 11.2 min now the longest. On this branch every push plans FULL (the plan
diffs the whole branch against its merge base, and the branch changes ci.yml and scripts/), so the
skip path is proven by the plan tests, not by a run here: the coordinator can confirm it with a
web-only branch.

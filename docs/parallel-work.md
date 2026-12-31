# Parallel work

How several agents build Kaiju tickets at the same time without colliding. One coordinator session
picks ready tickets, starts one agent per ticket, reviews and merges; ticket agents follow the rules
below.

## One ticket, one worktree, one branch

The paths below assume the main checkout at `../Kaiju` and worktrees beside it; the directory names
are your choice (checkouts made before the rename may still be called `Kobe…`), only the lane
name below is derived from them.

```bash
git worktree add ../Kaiju-wt<N> -b kobe-<N>-<slug> origin/main
cp ../Kaiju/CLAUDE.local.md ../Kaiju-wt<N>/  # local infra notes (gitignored)
cd ../Kaiju-wt<N> && pnpm install --frozen-lockfile
```

Never work in another ticket's worktree or push to its branch. Remove the worktree after merge.

## Ledger

Each ticket keeps its working notes in `docs/ledger/KOBE-<N>.md` (start from
[`docs/ledger/TEMPLATE.md`](ledger/TEMPLATE.md)): status, decisions, open questions, evidence.
Only the coordinator edits [`docs/RUN-LEDGER.md`](RUN-LEDGER.md), which is a short index.
Keep a ticket ledger under ~150 lines: decisions and links to evidence, not pasted logs.

## Handoff and token budget

The coordinator starts each ticket agent with a generated `BRIEF.md` in the worktree
(`scripts/hadron.sh brief <N>`) and the prompt in [agent-prompt.md](agent-prompt.md), which also
sets the model per job and the review level per diff. Ticket agents read the brief instead of the
whole spec and other ledgers, run `pnpm verify` before pushing (it formats and, with
`KAIJU_TEST_DATABASE_URL` set, runs the DB tests), wait for CI with exactly one background
`gh pr checks <n> --watch` (never a loop around `pgrep` or `sleep`), and end with a report of at
most 150 words that states their token use.

## verify, verify:full and CI (KOBE-927)

One repo, one pipeline; each step runs only what a change can affect, and the merge queue runs
everything, so nothing reaches `main` less checked.

- **`pnpm verify`** (ticket agents): checks what the branch changed against `origin/main` (merge
  base, including uncommitted and untracked files). `scripts/affected/plan.mjs` picks the
  packages: the changed packages, their dependants (Turbo), and packages whose sources name a
  changed file's folder (tests that read `charts/kaiju/values.yaml` or `docs/install.md`).
  Prettier runs on the changed files; lint, typecheck and test on those packages plus `@kaiju/db`
  (its tests are the repo-wide guards, never cached, KOBE-823). Only with `KAIJU_TEST_DATABASE_URL`
  set (without it no Postgres suite runs; `scripts/check-test-db-env.sh` fails when only the
  pre-rename variable is set): `test:db` on the affected packages with Postgres suites, and `@kaiju/db`'s catalog check, cross-team probe suite and team-deleting
  guards always (~12 s; its whole `test:db`, ~8 min, only when `@kaiju/db` is affected); then the public
  hygiene, site wording, rename and licence guards, always. A change outside every package and
  `docs/ledger/` runs `verify:full`: root config, lockfile, `scripts/`, `images/`, `e2e/`,
  `.github/`, and every other doc (tests read `docs/` through paths a text match cannot see).
  It prints the plan and why; `node scripts/affected/plan.mjs` shows it without running anything.
- **`pnpm verify:full`** (coordinator, gate tickets, and before a combined PR): the old full
  chain over every package.
- **CI on a push**: `static` (format, build, typecheck, lint, licences, guards, the chart on
  Helm 4) runs in full; unit tests follow the same plan, the web's in two shards only when the web
  is affected; the `db` jobs only when a package with Postgres suites is affected. The required checks `checks` and
  `db` still report, passing when the plan skipped a job. **Merge queue and `main`**: always the
  full suite.
- **The k3d end-to-end suite and its image builds run in the merge queue** (and on `main`,
  nightly, on demand), not on branch pushes or pull requests: `e2e.yml` skips its image builds and shards on a PR, and the
  required `images` and `k3d` checks pass there only when its `changes` job succeeded. The image
  workflows (`sandbox-image.yml` and its siblings: build, image tests, Trivy) still run on a pull
  request, and in the queue, when it changes their paths (`scripts/ci-image-paths.sh`, which runs
  them whenever the file list cannot be read or may be truncated). A failing shard therefore
  shows up when the PR is enqueued; run the shard by hand (`e2e.yml`, `workflow_dispatch` with
  `shards`) to try a risky change before that.
- The plan's rules and their tests: `scripts/affected/lib.mjs`, `scripts/affected/plan.test.mjs`
  (run by `static` and by both verifies). When in doubt they run more, never less.

## Shared files

| File                                               | Rule                                                                                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/db/src/tenancy/<area>.ts`                | Add your tables to your spec area's file only. `tenancy.ts` combines the areas; don't edit it to add tables.                                                                          |
| `packages/db/src/testing/probe-fixtures/<area>.ts` | Probe fixtures per area, spread into `index.ts` (one line per area).                                                                                                                  |
| `packages/db/src/schema/`                          | New tables in new files; add one `export *` line to `index.ts`.                                                                                                                       |
| `packages/db/drizzle/`                             | See [Migrations](#migrations).                                                                                                                                                        |
| `services/server/src/routes/`                      | One route module per area, mounted with one line in `app.ts`.                                                                                                                         |
| `packages/protocol`                                | Contracts are agreed before dependants start; change a published contract only in its own PR, never inside a feature PR.                                                              |
| Queries on `threads` / `thread_entries`            | Always state `team_id` explicitly, even inside `withTeam()` (break-glass policy; see `packages/db/README.md`). Enforced by `services/server` tests `team-filter` and `threads-plans`. |
| `charts/kaiju/values.yaml`                         | Add values under your component's key; don't reorder or reformat other sections.                                                                                                      |
| `docs/audit-log.md` event table                    | Generated (KOBE-815): add an event's row to `audit/events/<area>.doc.ts` in name order, run `pnpm --filter @kaiju/db audit:doc`; never edit the table.                                |
| `services/server/openapi.json`                     | Not committed (KOBE-815): `pnpm --filter @kaiju/server openapi` writes it; routes show in review in the route-inventory snapshot.                                                     |

`schema/index.ts` and `probe-fixtures/index.ts` use git's `union` merge driver
(`.gitattributes`), so two branches that each append a line merge cleanly when merged locally
(GitHub's own conflict check may ignore it: merge `origin/main` locally before merging a PR). Union
never reports a conflict, so keep those files to one entry per line and run `pnpm typecheck` after
every merge: a stale or duplicate line only shows up there.

## Bringing a branch onto main (or onto another branch)

```bash
scripts/onto-main.sh                    # onto origin/main
scripts/onto-main.sh origin/group-88-x  # stacked: onto an unmerged branch
```

One step for every branch (KOBE-815): it fetches the base, runs `db:rebase` against it when the
branch has migrations (otherwise merges it), runs `pnpm install` if the lockfile moved, resolves
conflicts in generated files by regenerating them (the `docs/audit-log.md` event table; the
route-inventory snapshots, only when they conflict; a branch's old `services/server/openapi.json`
is dropped), regenerates the audit table and commits it, then prints what still needs a human. On
a conflict it cannot resolve it stops with the list: resolve, `git commit`, and run it again with
the same base (it resumes an interrupted `db:rebase`). It needs a clean working tree.

**Stacking.** A branch that needs another unmerged branch (a feature half on its migration half,
or a migration on another migration) starts from that branch or brings itself onto it with
`scripts/onto-main.sh origin/<that-branch>`. When the branch underneath moves, run it again with
the same base; after it merged, run it with no base. Migrations are regenerated each time, after
the base's, so the stack never holds two migrations with one number. A stacked PR merges after
the one underneath; run `scripts/onto-main.sh` (onto main) before it enters the merge queue.
Stacking relies on the branch underneath landing as it is, with its own commits: our PRs land as
merge commits through the merge queue. Never squash, `reset --soft` or recreate a branch others
are stacked on (and don't fold it into a combined PR) without recreating the stacked branches
from the new tip: their fork point would no longer hold its migrations, so they would look like
the stacked branch's own and be re-created. `db:rebase` refuses when one of the branch's own
migrations is already on the base under another number with the same name and SQL.

**A branch from before KOBE-815** has no `scripts/onto-main.sh` and still adds audit rows to the
old hand-written table. The script is not on that branch, so call it by path from a checkout of
main (at or after KOBE-815) while your shell stands in the old branch's worktree: it acts on the
worktree it is run in (the branch there, not main's checkout), using the main checkout's copy of
the script file only. Or merge main into the branch first:

```bash
cd ../Kaiju-wt<N>                         # the old branch, clean working tree
../Kaiju/scripts/onto-main.sh             # ../Kaiju: a checkout of main at or after KOBE-815
# it drops the branch's services/server/openapi.json and stops on docs/audit-log.md:
git checkout --theirs -- docs/audit-log.md
#   move each row the branch added or changed, e.g.
#   | `auth.sign_in.throttled` | site | `userId`, `until` | <when> |
#   into packages/db/src/audit/events/<area>.doc.ts, in name order:
#   "auth.sign_in.throttled": { fields: "`userId`, `until`", when: "<when>" },
#   (a "—" fields cell becomes fields: "")
git add docs/audit-log.md packages/db/src/audit/events/<area>.doc.ts
git commit --no-edit
scripts/onto-main.sh                      # now on the branch: regenerates and commits the table
```

**Two branches adding audit events** no longer collide: each area's rows are in name order and
the generated table is sorted and unpadded, so additions land on different lines. Only two events
that sort next to each other can still touch the same lines; `scripts/onto-main.sh` regenerates
the table then.

## Migrations

Drizzle numbers migrations and chains their snapshots, so two branches that both add a migration
always conflict (two `0004_*`, the journal, the snapshot chain). Never resolve those conflicts by
hand. Land a ticket's migration in its own small PR first (schema, migration, RLS policy, probe
fixtures), then the feature PR without a snapshot in its diff. `drizzle/meta/*_snapshot.json` is
marked generated in `.gitattributes`: collapsed on GitHub, skipped in review. When `main` has moved
on and your branch has migrations, `scripts/onto-main.sh` runs this for you; by hand:

```bash
pnpm --filter @kaiju/db db:rebase                          # stash yours, merge origin/main, regenerate
pnpm --filter @kaiju/db db:rebase --base origin/group-88-x # the same onto another branch (stacked)
# on other conflicts: resolve, commit the merge, then
pnpm --filter @kaiju/db db:rebase --apply
```

The base also comes from a positional ref or `KAIJU_DB_REBASE_BASE`; default `origin/main`. The
branch's own migrations are the journal entries neither the base nor the fork point has, so a
branch stacked on one that was regenerated since leaves the old copies of that branch's
migrations to it.

The script regenerates all your schema changes as one migration and re-creates each custom
migration (RLS policies, data fixes) after it with its original SQL. It merges rather than rebases,
so expect a merge commit; your original migrations stay in history (`HEAD~1` of the drop commit),
and a dev database that ran them must be reset. Do it just before your PR merges; CI's `db` job
(`drizzle-kit check`, schema-vs-migrations check, journal order test, cross-team probe) must stay
green afterwards.

### Hand-written migrations

A migration whose first line is `-- kobe:hand-written` changes the schema with SQL that drizzle
cannot generate (renames, `IF NOT EXISTS`, `NOT VALID`). `db:rebase` keeps its SQL **and its
snapshot** and only renumbers it, so it refuses (`packages/db/scripts/migration-plan.mjs`) when:

- the branch also has a generated migration (land them in separate PRs), or
- `main` changed the schema after the branch forked: the kept snapshot would miss main's change.

So a branch with a hand-written migration merges **before** any other schema-changing PR in the
queue (group-1-fixes, KOBE-252's `0098_events_schedule_latest`, is such a branch). If main moved
anyway, rebase it by hand:

1. `git merge origin/main`, taking main's `drizzle/` (journal and snapshots) on conflict.
2. Move the hand-written SQL to the next free number, and add its journal entry (next `idx`, a
   `when` after main's last).
3. Re-derive its snapshot: copy main's newest snapshot, apply the migration's schema change to it
   (the same column, constraint or rename as in the old snapshot's diff against its predecessor),
   set a new `id` and `prevId` = main's newest snapshot `id`.
4. `pnpm --filter @kaiju/db db:check` must print no changes; run `pnpm --filter @kaiju/db test:db`.

SQL-only objects (indexes, policies, `NOT VALID` checks) are not in the snapshot, so they need no
step 3.

A concurrent index migration (`-- kobe:no-transaction` on the second line, KOBE-734) is a
hand-written migration too; how to write one is in
[development.md](development.md#migrations).

## Shared environments

- **Postgres for tests:** `KAIJU_TEST_DATABASE_URL` points at a server, not a database. Each test
  file or suite creates its own throwaway database and roles, so agents can share one server (the
  dev Postgres; URL in `CLAUDE.local.md`). Each worktree is a **test lane** (KOBE-482):
  - **Picking the lane:** `KAIJU_TEST_DB_LANE` (1-20 of `[a-z0-9]`; empty means no lane), else the
    worktree directory name lowercased to `[a-z0-9]` without a leading `kaiju` (`Kaiju-wt482` →
    `wt482`, `Kaiju` → `kaiju`; directories named `Kobe…` before the rename drop `kobe` the same
    way, so their lanes stay). CI sets `CI`, so it has no lane unless `KAIJU_TEST_DB_LANE` is set:
    one database per job, as before.
  - **What a lane changes:** every DB suite's global setup creates `kaiju_lane_<lane>` if missing
    (`prepareTestLane`), tests reach the server through that database instead of `postgres`, and
    every throwaway database and role is named `kaiju_<kind>_<hex>_<lane>` (`testNameSuffix()` in
    `@kaiju/db/testing`; use it for any database or role a test creates). Roles are cluster-wide but
    random per suite, and setup never drops a role it did not create, so lanes never touch each
    other's objects.
  - **Connections:** lanes share the server's `max_connections` (100 on the dev Postgres) and a
    server DB file peaks at about 12. Two lanes running the full server suite at once with the
    default `KAIJU_DB_TEST_WORKERS=4` passed (2026-10-22, 10 min each); with three or more lanes on
    the server suite at once, set `KAIJU_DB_TEST_WORKERS=2` per lane.
  - **Cleaning up:** a crashed run leaves its lane's databases behind. With the lane idle,
    `pnpm --filter @kaiju/db build` then `pnpm --filter @kaiju/db test:lanes` lists lanes with their
    database and role counts and `pnpm --filter @kaiju/db test:lanes drop <lane>` drops one (its
    `kaiju_lane_<lane>` database, its throwaway databases and roles). Drop a worktree's lane when you
    remove the worktree. Leftovers named without a lane (`kaiju_test_<hex>`) predate lanes or come
    from runs with `KAIJU_TEST_DB_LANE=""`. Every DB suite's setup also drops, on the
    `KAIJU_TEST_DATABASE_URL` server, up to 100 throwaway databases (`kaiju_test_<hex>[_<lane>]`,
    `kaiju_up_<hex>[_<lane>]`, any lane) created more than a day ago with no session connected (a
    plain `DROP DATABASE`, which Postgres refuses while anyone connects), and removes
    `kaiju-upgrade-*` temp dirs older than an hour (KOBE-743). Leftover roles are not swept.
  - **Names from before the rename (KOBE-752):** these names started with `kobe_` until the
    repository was renamed, and checkouts on older code still create them. Listing and dropping a
    lane, and the stale-database sweep, cover both prefixes (`kobe_lane_<lane>`,
    `kobe_<kind>_<hex>_<lane>`, `kobe_test_…`, `kobe_up_…`) under the same rules, so nothing needs
    renaming on the server; old names disappear as their lanes are dropped and the sweep runs.
- **Tilt against the real cluster:** each agent uses its own namespace and port-forward:

  ```bash
  KAIJU_DEV_NAMESPACE=kaiju-dev-<N> KAIJU_DEV_WEB_PORT=30<NN> tilt up --port 103<NN> ...
  ```

  The namespace must be `kaiju-dev` or start with `kaiju-dev-`. k3d dev stays on `kaiju-dev`.

- **k3d end-to-end on the remote Docker host:** one cluster at a time (inotify limits). Prefer CI's `e2e` job;
  run `e2e/run.sh` locally only when the coordinator says the cluster is free.

## Merging

The coordinator merges one PR at a time. Before each merge: bring the branch up to date with
`main` (`scripts/onto-main.sh`), wait for CI green
(`checks`, `db`, `images` and `k3d`; on a PR the last two pass without building, and the
merge queue runs the image builds and the e2e shards), and act on the review.

# Hottest queries with pg_stat_statements

`pg_stat_statements` counts every statement Postgres runs, by shape: calls, time, rows, blocks,
WAL. The [2027-01 baseline](baseline-2027-01.md) had to sample `pg_stat_activity` instead, which
misses short statements and only sees what runs during the sample. On the bundled CloudNativePG
cluster it is one chart value, off by default (KOBE-1083).

## Switching it on

```yaml
postgres:
  cnpg:
    pgStatStatements:
      enabled: true
```

**This restarts Postgres, and so does switching it off.** The library can only be loaded when the
server starts, so CloudNativePG restarts the instances one after the other: standbys first, then
the primary, by switchover (writes are interrupted for a few seconds) when `instances` is above 1
and `primaryUpdateMethod` is `switchover`. With one instance the database is down until it is back.
Do it in a quiet period.

The chart sets only `pg_stat_statements.*` settings. From them CloudNativePG
([managed extensions](https://cloudnative-pg.io/documentation/current/postgresql_conf/#managed-extensions))
adds the library to `shared_preload_libraries` and runs `CREATE EXTENSION` in every database that
accepts connections, `template1` included; without them it removes the library and drops the
extension, and the statistics with it. The PostgreSQL image must contain the library, or the
server does not start: the chart's default image does (checked on 17.11); check your own
`postgres.cnpg.imageName` first.

| Setting                            | Chart  | Why                                                                                                                                                            |
| ---------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pg_stat_statements.max`           | `5000` | Postgres' default number of distinct statements; raise it when `dealloc` (query 1) keeps growing. Changing it restarts the instances                           |
| `pg_stat_statements.track`         | `top`  | Statements the clients sent; `all` also counts those inside functions                                                                                          |
| `pg_stat_statements.track_utility` | `off`  | Utility statements keep their literals: with `on`, the password in an `ALTER ROLE ... PASSWORD` is readable in the view. `BEGIN` and `COMMIT` are left out too |

Override them with the same keys in `postgres.cnpg.parameters`. Any `pg_stat_statements.*` key
there loads the library even with `enabled: false`.

For an external Postgres, set `shared_preload_libraries` and these settings on the server, restart
it, and run `CREATE EXTENSION pg_stat_statements` in Kaiju's database as a superuser.

## Who can read it

- A **superuser** or a member of **`pg_read_all_stats`** sees every role's statements. In the
  bundled cluster that is `psql` inside an instance's pod (below).
- **Any other role** can select from the view, but for other roles' statements it gets the counters
  with the text `<insufficient privilege>`. The app role, `kobe_app`, therefore reads the shapes of
  its own statements (all Workspaces run as that role), without their values. Kaiju never queries
  the view.
- Only a superuser can reset it (`pg_stat_statements_reset()`).

Values are replaced by `$1`, `$2`, …, but Postgres documents that literals can still appear when
entries are evicted at a high rate. Treat the output like a log: look before you share it.

Do not enable it on the server behind `KAIJU_TEST_DATABASE_URL`: test databases are copied from
`template1`, so they would hold the extension's two views, and the RLS catalog check refuses any
view it does not know.

While it is on, each run of the migration Job logs about 100 harmless warnings, `no privileges
could be revoked for … "pg_stat_statements"`: it resets the app roles' grants on everything in
`public`, and the views belong to the superuser.

## Reading it

```bash
PRIMARY=$(kubectl -n <namespace> get cluster <release>-pg -o jsonpath='{.status.currentPrimary}')
DB=$(kubectl -n <namespace> get cluster <release>-pg -o jsonpath='{.spec.bootstrap.initdb.database}')
kubectl -n <namespace> exec -i "$PRIMARY" -c postgres -- psql -X -d "$DB" < docs/perf/pg-stat-statements.sql
```

[`pg-stat-statements.sql`](pg-stat-statements.sql) is read-only and prints, for Kaiju's database:

| Query            | Answers                                                         | In the baseline                                                         |
| ---------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1 window         | since when, how many entries, whether any were evicted          | –                                                                       |
| 2 total time     | which statements the primary spends its time on                 | "Top statement shapes" (share of samples)                               |
| 3 calls          | sweeps and per-transaction overhead, with calls per second      | the background sweeps; `withTeam`'s `set_config` and nested-scope check |
| 4 mean time      | slow statements called at least 20 times                        | the slow-statement log (only statements of 1 s and more)                |
| 5 reads and temp | reads from outside `shared_buffers`, sorts that spilled to disk | cache hit, temp files (whole database only)                             |
| 6 WAL            | which statements write what the standbys and the archive carry  | "Busiest writes" (per table only)                                       |

Counters add up since the last reset. For a comparable window, reset as the superuser, wait (the
baseline sampled 2 idle minutes; an hour or a day of ordinary use says more), then read:

```bash
kubectl -n <namespace> exec "$PRIMARY" -c postgres -- psql -X -d "$DB" -c 'SELECT pg_stat_statements_reset()'
```

Limits: execution time only (planning is not counted; `pg_stat_statements.track_planning` costs
more, and the baseline found planning larger than execution for the sweeps); the server, scheduler
and gateway share one role, so callers are told apart only by the statement (the sampling profile
has `application_name`); each instance keeps its own counters, so after a switchover the new
primary's start with what it ran as a standby.

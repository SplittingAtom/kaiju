# KOBE-981: Evaluate a transaction-mode PgBouncer pooler (CNPG Pooler) for Kaiju

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #1019); earlier: in review (PR #1019): **no-go**, docs only
- **Branch / worktree:** `kobe-981` in `../Kobe-wt981`
- **Depends on:** KOBE-966 (connection budget), KOBE-967 (HA-2: no pooler now), KOBE-979 (commit
  path, 60-session run), KOBE-1004 (PR #1015: large tier, max_connections 300, CPU alerts)

## Session-state audit (app-role code; "safe" = correct through PgBouncer transaction mode)

| Where                                                                                                                                                                                                                                                              | What                                                                                                  | Through a transaction pooler                                                                                                                          | Change needed                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/db/src/client.ts:297-301` (`appSessionHook`)                                                                                                                                                                                                             | session `SET statement_timeout`, `SET idle_in_transaction_session_timeout` once per client connection | **unsafe**: lands on one random server connection, leaks to other clients, others keep the role default                                               | role defaults (`ALTER ROLE kobe_app IN DATABASE kobe SET ...`, already documented) or PgBouncer `query_timeout`/`idle_transaction_timeout`; drop the SET when pooled |
| same, standby probe (`pg_is_in_recovery()`)                                                                                                                                                                                                                        | KOBE-967 per-connection check                                                                         | meaningless (probes one backend once); the Pooler targets `-rw`, PgBouncer reconnects                                                                 | keep; rely on Pooler `type: rw`                                                                                                                                      |
| `services/server/src/lock-connections.ts:126` users: `retention/job.ts:701`, `sandbox/reconcile-lock.ts:38`, `skills/default-sync.ts:169`, `skills/rescan.ts:218`, `skills/usage-snapshot.ts:373`, `skills/hash-checks.ts:243`, `connectors/skill-sync/run.ts:273` | session `pg_try_advisory_lock` held across many transactions (leases)                                 | **unsafe**: lock and unlock may reach different backends; a leaked lock is re-entrant for any client on that backend, so two replicas can run the job | a separate direct (`-rw`) lock pool in server and scheduler                                                                                                          |
| `services/server/src/routes/setup.ts:69,78`                                                                                                                                                                                                                        | session `pg_advisory_lock` around first-run setup                                                     | **unsafe** (same)                                                                                                                                     | direct lock pool, or `pg_advisory_xact_lock` in one transaction                                                                                                      |
| `services/server/src/models/leader-lock.ts:41,62`                                                                                                                                                                                                                  | gateway-sync leader lock on the LISTEN session                                                        | safe only while LISTEN is direct                                                                                                                      | none (LISTEN stays direct)                                                                                                                                           |
| `services/server/src/pg-listen.ts:118,336,349`, `services/model-gateway/src/listener.ts:105`, `services/egress-proxy/src/change-listener.ts:101`                                                                                                                   | LISTEN + session `SET tcp_keepalives_*`, `idle_session_timeout = 0`                                   | **unsafe** (pg-listen's delivery probe detects it and stays down)                                                                                     | a `KAIJU_DATABASE_DIRECT_URL` for listeners in server, scheduler, gateway, egress                                                                                    |
| `services/server/src/memory/items/run-memory.ts:341`                                                                                                                                                                                                               | named prepared statement (`kaiju_sm_<hash>`, protocol level)                                          | safe with PgBouncer >= 1.21 and `max_prepared_statements > 0` (CNPG pgbouncer 1.24.1); refused otherwise                                              | set `max_prepared_statements` (e.g. 200) in the Pooler                                                                                                               |
| drizzle / node-postgres everywhere else                                                                                                                                                                                                                            | unnamed extended-protocol statements, no cursors, portals, temp tables, `WITH HOLD`                   | safe                                                                                                                                                  | none                                                                                                                                                                 |
| `packages/db/src/with-team.ts:34`, `with-user.ts:37`, `team-scan.ts:53,58`, `quick-setup.ts:118,121`, `break-glass/portable-read.ts:179,186`, `break-glass/read.ts:343-350`                                                                                        | `set_config(..., true)` inside a drizzle transaction                                                  | safe (transaction-local; tenancy exceptions unchanged)                                                                                                | none                                                                                                                                                                 |
| `services/server/src/event-stream/read.ts:220`                                                                                                                                                                                                                     | `BEGIN READ ONLY; SELECT set_config(..., true)` as one simple query, then the read, then COMMIT       | safe (the server connection stays linked until the transaction ends)                                                                                  | none                                                                                                                                                                 |
| other `set_config('lock_timeout'/'statement_timeout', ..., true)` (append.ts:394, runs/store.ts:232, thread-search.ts:173, vector-leg.ts:82, table-sweeps.ts:189, ...)                                                                                             | transaction-local                                                                                     | safe                                                                                                                                                  | none                                                                                                                                                                 |
| `pg_advisory_xact_lock` (sso-required.ts:18, audit/seal.ts:75, audit/pii.ts:89, triggers and functions in migrations)                                                                                                                                              | transaction-scoped                                                                                    | safe                                                                                                                                                  | none                                                                                                                                                                 |
| budget reservation functions (`packages/db/drizzle/0152_reserve_full_holds.sql:77,86`, `0148_eval_cap_reserve.sql:106,115`)                                                                                                                                        | `set_config(..., true)` + `pg_advisory_xact_lock`, invoker rights, pinned `search_path`               | safe                                                                                                                                                  | none                                                                                                                                                                 |
| run hints (`event-stream/hint-notifier.ts`), in-transaction `pg_notify`                                                                                                                                                                                            | NOTIFY sent at COMMIT                                                                                 | safe                                                                                                                                                  | none                                                                                                                                                                 |
| scheduler Site facts pool (KOBE-934, `deps.ts:374`)                                                                                                                                                                                                                | a second connection used while a team transaction is open                                             | safe, but a nested wait: a too small `default_pool_size` could deadlock (all server connections held by transactions waiting on it)                   | pool size > peak concurrent transactions, or keep it direct                                                                                                          |
| migrator (`packages/db/src/migrate.ts:322,329,222`, `migration-runner.ts:162,174`)                                                                                                                                                                                 | session advisory lock, session `SET lock_timeout`, `CREATE INDEX CONCURRENTLY`                        | unsafe                                                                                                                                                | none: owner role, always direct                                                                                                                                      |
| `kaiju backup` (`packages/cli/src/backup.ts:104-114`)                                                                                                                                                                                                              | exported snapshot + `pg_dump --snapshot`                                                              | unsafe                                                                                                                                                | none: always direct                                                                                                                                                  |
| `pg_stat_activity.application_name`                                                                                                                                                                                                                                | startup parameter                                                                                     | PgBouncer forwards it to the linked backend; idle backends show the last client's                                                                     | docs only                                                                                                                                                            |

## Design (not built: no-go)

- `postgres.cnpg.pooler.enabled` (default false; today the schema refuses the key, pinned by
  `charts/kaiju/tests/cnpg-ha.test.ts:138`). Renders a CNPG `Pooler` (`cluster: <fullname>-pg`,
  `type: rw`, `instances: 2`, `pgbouncer.poolMode: transaction`, parameters
  `max_prepared_statements: "200"`, `default_pool_size`, `max_client_conn`,
  `server_reset_query: ""`), pod anti-affinity preferred and a PDB (minAvailable 1).
- Through the pooler (`<fullname>-pg-pooler-rw:5432`): server and scheduler query pools,
  event-stream pool, Site facts pool (sized), run hints, model gateway pools, egress proxy pool.
  Direct to `-rw`: every LISTEN connection, a new 2-connection lock pool per server and
  scheduler pod (lease jobs, setup), migrate Job, `kaiju backup`. New env
  `KAIJU_DATABASE_DIRECT_URL` (falls back to `KAIJU_DATABASE_URL`).
- Credentials: CNPG's Pooler uses `auth_query` through its own `cnpg_pooler_pgbouncer` user and
  the cluster's TLS client certificate; apps keep the existing `kobe_app` basic-auth Secret, so no
  new Secret. External Postgres: the operator's own pooler, documented only.
- Session timeouts: role defaults need a superuser step (the migrate Job's owner role cannot run
  `ALTER ROLE`), or PgBouncer's `query_timeout` (2 min) and `idle_transaction_timeout` (5 min) on
  the Pooler; `appSessionHook` skips its `SET` when pooled.
- Network policies: app pods -> pooler pods 5432; pooler pods -> `-rw` 5432; the existing
  app -> `-rw` rules stay for the direct paths.
- Monitoring: the CNPG Pooler exposes PgBouncer metrics on port 9127 (`cnpg_pgbouncer_*`:
  `pools_cl_waiting`, `pools_sv_active`, `stats_avg_wait_time`); `pooler.monitoring` adds a
  PodMonitor; an alert on `cnpg_pgbouncer_pools_cl_waiting > 0` for 5 m would join the
  `metrics.prometheusRule` group from KOBE-1004.
- Budget: server connections = pooler instances x `default_pool_size` + direct (listeners + lock
  pools); `KAIJU_DB_BUDGET_*` would count those instead of the app pools.

## Measurement (throwaway Postgres 17 + CNPG's PgBouncer 1.24.1 image on the remote Docker host)

pgbench 20 s per cell, three containers on one bridge network (bench, PgBouncer, Postgres), so a
pooled statement crosses two hops on one host; in a cluster add one pod-to-pod hop. Postgres 17,
`max_connections 200`, `shared_buffers 512MB`; PgBouncer transaction mode, `default_pool_size 20`,
`max_prepared_statements 200`. Commit path = KOBE-979's append shape: BEGIN; `set_config(team,
true)`; one `run_events`-like INSERT; COMMIT (local disk, synchronous_commit on).

| Workload (pgbench `-M`, clients) | Direct latency | Pooler latency | Added     | Direct tps | Pooler tps |
| -------------------------------- | -------------- | -------------- | --------- | ---------- | ---------- |
| `SELECT 1` simple, 1             | 0.057 ms       | 0.102 ms       | +0.045 ms | 17 564     | 9 850      |
| `SELECT 1` extended, 1           | 0.063 ms       | 0.112 ms       | +0.049 ms | 15 852     | 8 946      |
| `SELECT 1` prepared, 1           | 0.048 ms       | 0.118 ms       | +0.070 ms | 20 818     | 8 465      |
| `SELECT 1` extended, 16          | 0.238 ms       | 0.569 ms       | +0.33 ms  | 67 355     | 28 098     |
| `SELECT 1` extended, 64          | 1.026 ms       | 2.822 ms       | +1.8 ms   | 62 397     | 22 675     |
| commit path simple, 1            | 1.616 ms       | 1.691 ms       | +0.075 ms | 619        | 591        |
| commit path simple, 16           | 1.892 ms       | 2.977 ms       | +1.1 ms   | 8 455      | 5 375      |
| commit path simple, 64           | 5.687 ms       | 14.882 ms      | +9.2 ms   | 11 254     | 4 301      |

- Uncontended, the hop costs ~0.05 ms per statement (~0.075 ms per 4-statement commit, ~5 % of
  a local-disk commit; KOBE-979's Longhorn fsync is ~3.5 ms, so <3 % there). In a cluster add a
  pod-to-pod RTT per statement (~0.1-0.3 ms cross-node): ~0.5-1 ms per append transaction.
- One PgBouncer process is single-threaded and tops out near 20-29k statements/s here; under
  load it, not Postgres, sets latency (c=16: +1.1 ms; c=64 with pool 20: queueing, 2.6x).
  Kaiju's 60-session load is ~900-1050 tx/s (~4-5k statements/s): fits, but 2 instances would
  be needed for headroom as well as HA.
- Behaviour checks: session `SET` and advisory-lock semantics as above are PgBouncer's
  documented transaction-mode behaviour; named prepared statements ran (`-M prepared`) with
  `max_prepared_statements = 200`. Remaining cells (extended/prepared commit) not run: the
  simple ones already settle the question. Containers removed after.

## Decision: no-go (recommendation; Chris confirms)

- Connections are not the binding limit: KOBE-979 at 60 sessions used 59 connections; the limit
  there is primary CPU (KOBE-1004 large tier). Default budget 93 steady / ~165 peak fits 200; the
  large tier's 300 fits up to about 8 server + 4 gateway + 2 scheduler pods (~255 steady).
- A pooler needs real code changes (above: direct URL for listeners and lock pools, session
  timeouts moved off `SET`), adds a hop per statement and an HA component, and costs PgBouncer
  CPU (single-threaded per instance).
- **Turn it on when:** the steady budget of the replicas needed passes ~250 and `max_connections`
  cannot go above 300-400 (memory), or a managed Postgres caps connections below the budget, or
  the server's `postgres connection budget exceeds max_connections` warning appears with the
  large tier. Then build the design above (est. 2 tickets: direct URL + lock pool + timeouts;
  chart Pooler + monitoring).
- Docs: `docs/install.md` "High availability" explains why not and when; "Postgres connections"
  links it. `docs/metrics.md`: nothing (no new metrics).

## Gate1 steps

None needed for this decision. If Chris wants an in-cluster hop number: install a CNPG `Pooler`
(type rw, 1 instance, transaction mode) next to the gate1 Cluster and run pgbench from a pod
against `-rw` and the pooler Service (same script as above); remove the Pooler after.

## Open questions (for Chris or the coordinator)

- Confirm no-go and the ~250-steady threshold.

## Release note

`release-note: none`: install documentation only; nothing a member, admin or agent sees changes,
no `docs/guide` change.

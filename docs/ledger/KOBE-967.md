# KOBE-967: HA Postgres: CloudNativePG with 3 instances on gate1, clean reconnects, failover test

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (phase 1: code, chart, docs, plan); phase 2 (gate1 cutover + failover
  test under the 30-session load) waits for the coordinator's go
- **Branch / worktree:** `kobe-967-ha-postgres` in `../Kaiju-wt967`
- **Related:** KOBE-966 (sizing, connection budget, load harness), KOBE-979 (NOTIFY lock and
  commit latency: synchronous replication would make it worse)

## Reconnect audit (ac-2): what broke on a switchover, what changed

- **Process crash (fixed).** `createDb` pools had no `'error'` listener: a switchover ends idle
  sessions (FATAL 57P01), pg-pool re-emits that on the pool, and with no listener Node throws:
  server, scheduler, model gateway, egress proxy and every CLI pool would have restarted. The
  test suite hid it (`attachPoolErrorLogger` in db-setup). Now every pool listens.
- **Leaked pool slots (fixed).** drizzle 0.45's `transaction()` sends BEGIN before its
  try/finally: a BEGIN on a just-killed connection never released it; enough of them exhaust the
  pool (and `pool.end()` hangs). `packages/db/src/drizzle-begin-fix.ts` replaces the method
  (same steps, BEGIN inside the try, broken connections released as broken).
- **Lost clients reused (fixed).** After a FATAL, drizzle's ROLLBACK failed at once and the
  client went back to the pool before its socket close was seen; the next user got the dead
  client. A lost client is now ended at once (`_ending`), so the pool drops it on release.
- **Standby connections (new; review M2).** Every new app connection checks
  `pg_is_in_recovery()` in `appSessionHook` (same round trip as the SETs) and is refused as
  25006 on a standby, so no pool (event-stream reads included) reads from a demoted instance. A
  write answered with 25006 also closes its connection. (node-postgres has no
  `target_session_attrs`.)
- **Unknown commits (new; review M3).** A COMMIT of a transaction that wrote, or an autocommit
  statement that may write (`isReadStatement`: conservative; `SELECT kobe_*(...)`, `pg_notify`
  count as writes), cut with its connection becomes `CommitOutcomeUnknownError`.
  `isTransientDbError` is false for it; `retryTransient` never retries it.
- **Half-open sockets (new).** TCP keepalive (10 s idle, Node probes 1 s x 10) on every app pool,
  the event-stream pool and the gateway/egress LISTEN clients; their pings now time out (10 s).
  The server's LISTEN client already had both. Residual: a statement sent on a connection whose
  peer died before it was acknowledged waits for TCP retransmission (minutes); phase 2 measures
  whether a node loss hits it.
- **Requests in the cut (review M3):** each server and gateway request runs in
  `withDbWriteTracking`; the session hook records every possible commit. `503
database_unavailable` + `Retry-After: 2` only when nothing may have committed; otherwise `500
database_outcome_unknown` (the sandbox agent retries 429/502/503/504, not 500). A budget
  reservation cut mid-call is refused `500 budget_outcome_unknown` (a landed hold expires). Event-stream reads (read-only)
  retry for ~5 s (`retryTransient`); a read-only COMMIT that fails keeps its rows.
- **Already right (tests added or kept):** server `pg-listen` (reconnect, resubscribe, `listening`
  catch-up, leader lock), gateway and egress listeners (reconnect, flush caches, re-check
  tunnels), sandbox ingest (failed batch -> resend; cursor compare-and-set, so no duplicate
  events; after 5 failures the wire drops and the agent resumes), lock-guarded jobs (idempotent,
  next pass). MCP proxy, web, Bifrost hold no Postgres connection.

## Chart (ac-4)

`postgres.cnpg.affinity` (anti-affinity `preferred` by default), `enablePDB`,
`primaryUpdateMethod: switchover`, `replication.synchronous` (off: HA-1; refused when `number` >=
`instances`), `readServices`, `import` (one-time CNPG microservice import from an external server
into a new Cluster). No pooler option (HA-2). Writes always via `-rw`. Budget: standbys run the
same `max_connections`; WAL senders are not client connections; unchanged from KOBE-966 (~90
steady, ~160 peak, max 200). CNPG operator inventory row already exists (Apache-2.0).

## Decisions (Chris, 2026-12-11; ticket notes HA-1..5)

- **HA-1 asynchronous replication** (chart default and gate1). Synchronous would add a standby
  round trip inside the serialised NOTIFY-commit window on every streamed batch (KOBE-979).
- **HA-2 no connection pooler.** Services connect straight to `-rw`; the pooler option was taken
  out of the chart. A low-priority ticket may evaluate transaction-mode PgBouncer later.
- **HA-3 chart default stays 1 instance;** docs/install.md tells production sites to set 3.
- **HA-4 gate1 volumes** on a new StorageClass `longhorn-pg`: `numberOfReplicas: "1"`,
  `dataLocality: strict-local`, `volumeBindingMode: WaitForFirstConsumer`,
  `allowVolumeExpansion: true`, `reclaimPolicy: Retain`. CNPG replication gives the redundancy.
  20Gi per instance, sized at creation (no online resize).
- **HA-5 failover test:** a planned switchover and a primary pod kill, both under the
  30-session load. No node stop.
- Placement: label `kaiju.io/db=true` on compute4, compute5, compute6 with
  `podAntiAffinityType: required` (approved).

## gate1 migration plan (phase 2; nothing done yet)

Facts (read-only, 2026-12-11): old server = Deployment `pg` (image `kobe-pg:17-pgvector`,
17.12, pgvector 0.8.7, pg_trgm) in `kobe-gate1-deps` on compute1, PVC `pg-data` 10Gi Longhorn
(468 MB used), `max_connections` 200 (KOBE-966 applied). Databases: `kobe` 223 MB, plus old
copies `kobe_pre_ws` 114 MB and `kobe_rt` 26 MB (stay on the old server, not migrated). NP `pg`
admits namespace `kobe-gate1`. Release `kobe` (fullname `kobe`) in `kobe-gate1`, `postgres.mode:
external`, Secret `kobe-db`. No CNPG operator yet. Longhorn default replica count 3.

Before the window (no downtime):

1. Operator: `helm repo add cnpg https://cloudnative-pg.github.io/charts`; install
   `cnpg/cloudnative-pg` (pin the current 1.27.x/1.28.x chart) in `cnpg-system`. Apache-2.0,
   inventory row `cnpg` exists. Check the webhook and CRDs (`clusters.postgresql.cnpg.io`).
2. StorageClass `longhorn-pg` and node labels (HA-4, placement).
3. Rehearsal in a scratch namespace (`kaiju-pg-rehearsal`): a standalone Cluster with the same
   `import` stanza from the old `pg` (read-only use), 3 instances; time it, check row counts of
   every table against the source, vector + pg_trgm present, RLS `relforcerowsecurity` on the
   team tables. Then (review L6): run the cross-team probe suite (`probe.db.test.ts`,
   `user-probe.db.test.ts`) with `KAIJU_TEST_DATABASE_URL` at the scratch Cluster's superuser
   (port-forward; it builds its own database on that server), and on the imported `kobe` compare
   with the source: every team table `relrowsecurity` + `relforcerowsecurity` and its policies,
   `kobe_app` NOSUPERUSER NOBYPASSRLS owning nothing, every object owned by `kobe_owner`, the
   budget functions (`kobe_reserve_budget` and friends) not `SECURITY DEFINER` with their pinned
   `search_path`, and `kobe_app`'s table and function grants equal to the grants matrix after the
   migrate Job. Then delete the scratch namespace (its own throwaway, not a backup).
4. Main deploy of this PR's images to gate1 (normal deploy script), so the reconnect fixes run
   before the cutover.

Window (writes stopped; expected **8-12 min** of downtime, budget 20):

5. Backup, kept forever: `pg_dumpall --globals-only` + `pg_dump -Fc` of `kobe` (and the two old
   databases) in the pod, `kubectl cp` out to compute1 `~/kobe-gate1/backups/kobe-967-*`, check
   `\unrestrict` / `pg_restore -l`. Save `helm get values -o yaml > v.yaml.bak-pre-cnpg-967`.
6. Scale `kobe-server`, `kobe-scheduler`, `kobe-model-gateway`, `kobe-egress-proxy` to 0
   (downtime starts). Create Secret `kobe-pg-import` (key `password`) from the old superuser
   password without printing it.
7. `helm upgrade --reset-values -f v.yaml` with `postgres.mode: cnpg`, `cnpg.instances: 3`,
   `storage {size: 20Gi, storageClass: longhorn-pg}`, `affinity {podAntiAffinityType: required,
nodeSelector: {kaiju.io/db: "true"}}`, `import {enabled, host: pg.kobe-gate1-deps.svc,
passwordSecret: kobe-pg-import}`. CNPG creates `kobe-pg-1` and imports (~2-3 min), then
   clones `-2`, `-3` (~1 min each); the `kobe-migrate-initial` Job resets grants; pods start.
   If the import fails: fallback B, a standalone Cluster + manual `pg_restore` as superuser, and
   `postgres.mode: external` with `kobe-db` pointed at its `-rw` Service.
8. Checks: `kubectl get cluster kobe-pg` (3/3 ready, primary on a labelled node, instances on 3
   nodes), row counts vs the backup's, sign-in, a chat, System health (pg rows), the server
   connection budget log line, `pg_stat_replication` (2 streaming).
9. Scale the old `pg` Deployment to 0 (keep it and PVC `pg-data`; never delete). Then
   `import.enabled: false` in the values (ignored once the Cluster exists).

Rollback (any time until Chris signs off; ~3 min): `helm upgrade -f v.yaml.bak-pre-cnpg-967
--reset-values` after scaling the old `pg` back to 1. Helm deletes the Cluster; with
`longhorn-pg` Retain its volumes stay as released PVs. Writes made on CNPG in between are lost
unless dumped first (`kubectl cnpg`/`pg_dump` from `kobe-pg-rw`). Nothing on the old server is
changed by the cutover.

Failover test (ac-3, after cutover, with the KOBE-966 harness, 10 x 3 sessions, 300 s):
switchover (`kubectl cnpg promote` or patch `.spec.targetPrimary`) at ~60 s, force-delete the new
primary pod at ~180 s (HA-5: no node stop). Record: write gap per event (from the server
logs and the harness's error timeline), HTTP 503 count, runs ended vs failed, and from SQL:
per-run `run_events` seq gaps or duplicates (none expected), `runs` stuck in `running` after
the sweeper interval, duplicate `thread_entries`. Clean up as in KOBE-966 step 8.

## Docs

docs/install.md: new "High availability (CloudNativePG)" (values, replication mode, connections,
no pooler, what Kaiju does during a switchover, storage) and "Moving to bundled Postgres". No guide
change: operators only; members see at most a "database is switching over" error.

## Evidence (acceptance criteria -> test or command output)

- ac-1: plan above; gate1 apply pending (phase 2).
- ac-2: `packages/db/src/failover.db.test.ts` (pg_terminate_backend on idle and in-transaction
  connections, COMMIT cut, read-only connection), `drizzle-begin-fix.test.ts`,
  `failover.test.ts`; server `event-stream-scale.db.test.ts` "switchover" (every app session
  terminated: pools, LISTEN, event streams go on); `model-gateway/src/listener.db.test.ts`,
  `egress-proxy/src/change-listener.db.test.ts`; `core/app.test.ts`, `gateway/errors.test.ts`.
- ac-3: pending (phase 2).
- ac-4: chart `tests/cnpg-ha.test.ts`; decisions above for Chris; docs/install.md.

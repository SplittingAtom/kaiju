# KOBE-967: HA Postgres: CloudNativePG with 3 instances on gate1, clean reconnects, failover test

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** phase 1 merged (#915); phase 2 done on gate1 2026-12-11 (follow-up PR)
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

## Phase 2 on gate1 (2026-12-11, main fded8319bda6)

Before: old server Deployment `pg` (`kobe-pg:17-pgvector`, 17.12, en_US.utf8) in
`kobe-gate1-deps`, `kobe` 223 MB (+ old copies `kobe_pre_ws`, `kobe_rt`, not moved).

1. Disk: root on compute5/6/7 was 82/77/81 %; removed only untagged, unused, unpinned images
   (`crictl rmi` by id): now 37/31/33 % (compute4 62 %). Instance volumes are on the Longhorn disk.
2. Backups, kept: `kobe-967-<ts>` (globals + `kobe`, `kobe_pre_ws`, `kobe_rt`, -Fc) and, with
   writes stopped, `kobe-967-final-<ts>` (globals + `kobe`), with SHA256SUMS, beside the gate1
   values; `v.yaml.bak-pre-cnpg-967`, `pg-deploy-pre-967.yaml`.
3. Operator: chart `cnpg/cloudnative-pg` 0.30.0 (operator 1.31.0) in `cnpg-system`.
4. StorageClass `longhorn-pg` (1 replica, strict-local, WaitForFirstConsumer, Retain, expandable),
   `kaiju.io/db=true` on compute4-6; 20Gi per instance at creation.
5. Rehearsal (Cluster `kobe-pg-rehearsal`, 3 instances, then deleted with its volumes) found
   three product bugs, all fixed in this PR's chart/runner and worked around on gate1:
   - the pgvector bootstrap `DO $$ ... $$` reached Postgres as `DO $ ... $` (CloudNativePG 1.31)
     and initdb failed: the SQL now has no `$`;
   - the floating `postgresql:17` image on the node was 17.11; a 17.12 dump does not restore into
     it (`pg_attver`): pinned `17.12-202612070809-standard-bookworm`;
   - the migration Job refused `kobe_app` because the chart makes it a member of
     `pg_read_all_stats`: new `postgres.cnpg.appRoleInRoles`, `[]` on gate1 (follow-up below).
     Also kept the old collation: new `postgres.cnpg.locale` (en_US.utf8; CNPG's default is C).
     Checks on the imported copy: catalog identical to the source (RLS + FORCE on every table,
     policies, triggers, functions incl. `kobe_*` budget functions not SECURITY DEFINER with pinned
     search_path, `kobe_app` NOSUPERUSER NOBYPASSRLS owning nothing, objects owned by
     `kobe_owner`), `kobe_app` grants equal to the source (6792 rows) after the migrate Job; probe
     suites (`probe.db.test.ts`, `user-probe.db.test.ts`) passed against the scratch Cluster
     (1355 tests). Import of 3 instances: 140 s.
6. Cutover 18:23:30 UTC: services scaled to 0, final dump, `helm upgrade` (chart copy with this
   PR's chart changes; values `postgres.mode: cnpg` + the above). Import and migrate Job done by
   18:24:54, but pods waited: CNPG 1.31 creates the database without PUBLIC's CONNECT and
   `kobe_app` could not connect. `GRANT CONNECT ON DATABASE kobe TO kobe_app` by hand at
   18:29:32 (fixed in the runner here). Public endpoint down **6 min 6 s** (18:23:34-18:29:40);
   about 1.5 min without the CONNECT bug. Row counts of all 190 tables equal to the source at the
   stop (only rows written after the restart differ). 3/3 instances on compute5, 6, 4; 2 async
   standbys streaming; every LISTEN connection back; no service errors.
7. Old `pg` at 0 replicas, PVC `pg-data` kept. `import.enabled: false`; import Secret deleted.
   Helm revs 76 (cutover), 77 (+ stub egress), 78 (egress removed); values `v.yaml.post-cnpg-967`.
   `systemHealth.postgresVolume` not needed: in cnpg mode the chart finds the claims itself.
   Rollback (until Chris signs off, ~3 min): scale `pg` back to 1, `helm upgrade -f
v.yaml.bak-pre-cnpg-967 --reset-values`; the Cluster goes, its Retain volumes stay; writes made
   on CNPG since are lost unless dumped from `kobe-pg-rw` first.

Load (`e2e/load-chat.sh`, 10 x 3, 300 s, stub model; new `KAIJU_LOAD_WORKSPACES=load-c load-d`
because load-a/load-b were already approved for deletion, in their grace period):

| Run                      | Turns | Errors | send p95 | first event p95 | turn p95 | list / thread read p95 | Peak conns | Lock waits peak | tx/s |
| ------------------------ | ----- | ------ | -------- | --------------- | -------- | ---------------------- | ---------- | --------------- | ---- |
| KOBE-966 run 2 (old pg)  | 781   | 0      | 1192 ms  | 1368 ms         | 11.6 s   | 197 / 205 ms           | 58         | 17              | 692  |
| A: CNPG, no failover     | 858   | 0      | 222 ms   | 291 ms          | 9.7 s    | 64 / 64 ms             | 50         | 4               | 875  |
| B: switchover + pod kill | 705   | 24     | 190 ms   | 234 ms          | 12.1 s   | 76 / 62 ms             | 53         | 1               | 341  |

Run B: planned switchover at 18:40:45.8 (`status.targetPrimary`), new primary 18:40:50.2
(**~4.4 s**, two 1 s probes failed); force-killed primary pod at 18:42:32.0, primary back on
kobe-pg-1 at 18:42:35.0 (**~3 s**, one probe 503); 3/3 ready 18 s later. No Kaiju pod restarted.
Errors: 10 x 503 `database_unavailable` (retryable), 1 x 500 `database_outcome_unknown`, 13 turn
timeouts. Data: 712 runs, 0 duplicate and 0 missing `run_events` seqs, `last_seq` consistent, 0
duplicate `thread_entries`. **But 8 runs stalled** (5 at the switchover, 3 at the kill): their
events stop at the cut and they stay `running` (5 more `queued` behind them). The server logged
two ingest failures per run and no more; likely its retry `resend` falls in the sandbox
agent's 2 s resend dedupe (`RESEND_DEDUPE_MS`) and nothing asks again: follow-up ticket. They
end with the deletion of load-c/load-d.

Cleanup: members deactivated, stub alias/provider and namespace removed, deletion of load-c and
load-d requested (awaits Chris), Bifrost stub egress removed.

Follow-ups: (a) stalled runs after a DB cut: KOBE-994; (b) coordinator decision 2026-12-11: the
migration runner stays strict, so `postgres.cnpg.appRoleInRoles` accepts only `[]` (the
default) and System health's long-transaction row is Unknown on bundled installs; (c) merge this
PR before the next gate1 deploy: gate1's values use the new chart keys.

## Docs

docs/install.md: new "High availability (CloudNativePG)" (values, replication mode, connections,
no pooler, what Kaiju does during a switchover, storage) and "Moving to bundled Postgres". No guide
change: operators only; members see at most a "database is switching over" error.

## Evidence (acceptance criteria -> test or command output)

- ac-1: gate1 on CNPG, 3 instances on 3 nodes, async; backups and rollback above.
- ac-2: `packages/db/src/failover.db.test.ts` (pg_terminate_backend on idle and in-transaction
  connections, COMMIT cut, read-only connection), `drizzle-begin-fix.test.ts`,
  `failover.test.ts`; server `event-stream-scale.db.test.ts` "switchover" (every app session
  terminated: pools, LISTEN, event streams go on); `model-gateway/src/listener.db.test.ts`,
  `egress-proxy/src/change-listener.db.test.ts`; `core/app.test.ts`, `gateway/errors.test.ts`.
- ac-3: run B above: switchover ~4.4 s, pod kill ~3 s, no lost or duplicated events; 8 runs
  stalled (follow-up).
- ac-4: chart `tests/cnpg-ha.test.ts`; decisions above for Chris; docs/install.md.
